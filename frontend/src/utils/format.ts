export const Today = () => new Date().toISOString().slice(0, 10);
export const date = (s: string) =>
  new Date(s).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
export const cash = (v: number, c = "USD") =>
  new Intl.NumberFormat("en-US", { currency: c, style: "currency" }).format(
    v / 100,
  );
export const title = (s: string) =>
  s[0].toUpperCase() + s.slice(1).toLowerCase();
