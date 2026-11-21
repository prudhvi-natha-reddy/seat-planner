import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { post } from "./client.js";
import { keys } from "./hooks.js";
import { loadRazorpay, checkoutOptions } from "../lib/razorpay.js";

/**
 * Paying for a held order with Razorpay Checkout.
 *  1. POST /orders/:id/checkout: the server creates the Razorpay order (and extends the hold once).
 *  2. Razorpay's modal takes the payment.
 *  3. Its signed result goes to POST /orders/:id/payment, where the server verifies it and issues
 *     the tickets. If that request is lost, Razorpay's webhook settles the order anyway, and the
 *     page hears about it through "order:updated".
 *
 * phase: "idle" | "opening" (creating the order, loading Razorpay) | "open" (modal showing)
 *        | "confirming" (server is verifying)
 */
export function usePayment(orderId) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState("idle");
  const [error, setError] = useState(null);
  const modal = useRef(null);

  const setOrder = useCallback(
    (order) => qc.setQueryData(keys.order(orderId), (old) => (old ? { ...old, order } : old)),
    [qc, orderId],
  );
  const refetchOrder = useCallback(
    () => qc.invalidateQueries({ queryKey: keys.order(orderId) }),
    [qc, orderId],
  );

  const pay = useCallback(async () => {
    setError(null);
    setPhase("opening");
    try {
      const [{ order, checkout }, Razorpay] = await Promise.all([
        post(`/orders/${orderId}/checkout`),
        loadRazorpay(),
      ]);
      setOrder(order); // PAYMENT_IN_PROGRESS, with the extended deadline
      const instance = new Razorpay(
        checkoutOptions(checkout, {
          onPaid: async (proof) => {
            modal.current = null;
            setPhase("confirming");
            try {
              setOrder((await post(`/orders/${orderId}/payment`, proof)).order);
              qc.invalidateQueries({ queryKey: keys.myTickets });
            } catch (e) {
              setError(e);
              refetchOrder(); // the webhook may already have settled it
            } finally {
              setPhase("idle");
            }
          },
          onDismiss: () => {
            modal.current = null;
            setPhase("idle");
          },
        }),
      );
      // A declined attempt: Razorpay keeps its window open so the buyer can try another method.
      instance.on("payment.failed", (r) =>
        setError(new Error(r?.error?.description || "That payment did not go through.")),
      );
      modal.current = instance;
      instance.open();
      setPhase("open");
    } catch (e) {
      setError(e);
      setPhase("idle");
      refetchOrder();
    }
  }, [orderId, qc, setOrder, refetchOrder]);

  /** Closes Razorpay's window, e.g. when the hold ends: paying after that could only be refunded. */
  const close = useCallback(() => {
    modal.current?.close();
    modal.current = null;
    setPhase((p) => (p === "open" ? "idle" : p));
  }, []);

  useEffect(() => () => modal.current?.close(), []);

  return { pay, close, phase, error };
}
