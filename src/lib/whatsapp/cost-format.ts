const dollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
});

export function formatMicrodollars(micros: number | string | bigint) {
  return dollars.format(`${BigInt(micros)}e-6` as `${number}`);
}
