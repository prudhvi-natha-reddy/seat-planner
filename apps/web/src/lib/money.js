const fmt = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
/** Minor units (paise) -> display string. Division only ever happens here, for display. */
export const formatCents = (cents) => fmt.format(cents / 100);
