import { useEffect, useId, useRef, useState } from "react";

/**
 * The phone camera, reading QR codes. The only file that knows about html5-qrcode (the spec's
 * choice; its last release was April 2023), so it can be swapped without touching the page.
 * The library is imported on demand, so it is downloaded only when a scanner actually opens.
 *
 * It only READS codes: whatever text it finds goes to `onCode`, and the server decides.
 * @param {{ onCode: (text: string) => void, onUnavailable?: (message: string) => void }} props
 */
export function QrScanner({ onCode, onUnavailable }) {
  const id = `qr-${useId().replace(/:/g, "")}`;
  const [state, setState] = useState("starting"); // starting | running | unavailable
  // The latest callbacks, without restarting the camera every render.
  const handlers = useRef({ onCode, onUnavailable });
  handlers.current = { onCode, onUnavailable };

  useEffect(() => {
    let scanner = null;
    let stopped = false;
    (async () => {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import("html5-qrcode");
        if (stopped) return;
        scanner = new Html5Qrcode(id, {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          verbose: false,
        });
        await scanner.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 240, height: 240 } },
          (text) => handlers.current.onCode(text),
          () => {}, // "no code in this frame": not an error
        );
        if (stopped) await scanner.stop().catch(() => {});
        else setState("running");
      } catch (err) {
        if (stopped) return;
        setState("unavailable");
        const denied = /permission|notallowed/i.test(String(err?.name ?? err));
        handlers.current.onUnavailable?.(
          denied
            ? "Camera access was refused. Allow the camera, or type the code below."
            : "No camera could be started (it needs HTTPS or localhost). Type the code below.",
        );
      }
    })();
    return () => {
      stopped = true;
      if (scanner?.isScanning) scanner.stop().catch(() => {});
    };
  }, [id]);

  return (
    <div className="overflow-hidden rounded-2xl border-2 border-ink bg-ink">
      <div id={id} className="aspect-square w-full [&_video]:h-full [&_video]:object-cover" />
      {state === "starting" && (
        <p className="p-3 text-center text-sm text-paper" role="status">
          Starting the camera…
        </p>
      )}
    </div>
  );
}
