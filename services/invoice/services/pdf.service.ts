import PDFDocument from "pdfkit";
import type { InvoiceModel } from "../models/invoice.model.js";
export function pdf({
  header: v,
  items: rows,
}: ReturnType<InvoiceModel["get"]>) {
  return new Promise<Buffer>((resolve, reject) => {
    const d = new PDFDocument({ size: "A4", margin: 42 }),
      buffers: Buffer[] = [];
    d.on("data", (b) => buffers.push(b))
      .on("end", () => resolve(Buffer.concat(buffers)))
      .on("error", reject);
    d.font(
      "node_modules/@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff",
    );
    const teal = "#087e73",
      ink = "#15293a",
      amount = (n: unknown) => (Number(n) / 100).toFixed(2);
    d.fillColor(teal).fontSize(16).text(String(v.business), { width: 510 });
    d.moveDown(0.5)
      .fillColor(ink)
      .fontSize(25)
      .text("Invoice   " + v.number);
    d.fontSize(11).text(
      "Order " +
        v.orderNumber +
        "     /     " +
        v.status +
        "     /     " +
        v.currency,
    );
    d.moveDown().text(
      "Issued   " + (v.issueDate || "—") + "           Due   " + v.dueDate,
    );
    d.moveDown()
      .fillColor(teal)
      .text("BILL TO")
      .fillColor(ink)
      .text([v.name, v.email, v.phone, v.address].join("\n"));
    d.moveDown();
    const widths = [171, 37, 85, 79, 49, 90];
    function row(cells: string[], heading = false) {
      d.fontSize(9);
      const h =
        Math.max(
          ...cells.map((c, i) => d.heightOfString(c, { width: widths[i] - 5 })),
        ) + 16;
      if (d.y + h > 790) {
        d.addPage();
        if (!heading) header();
      }
      const y = d.y;
      if (heading) d.rect(42, y, 511, h).fill(teal);
      let x = 42;
      cells.forEach((c, i) => {
        d.fillColor(heading ? "white" : ink).text(c, x + 2, y + 7, {
          width: widths[i] - 5,
          align: i ? "right" : "left",
        });
        x += widths[i];
      });
      d.moveTo(42, y + h)
        .lineTo(553, y + h)
        .stroke("#dde6e8");
      d.x = 42;
      d.y = y + h;
    }
    function header() {
      row(["Item", "Qty", "Unit price", "Discount", "Tax", "Total"], true);
    }
    header();
    for (const i of rows)
      row([
        String(i.name) + "\n" + String(i.description),
        String(i.quantity),
        amount(i.unitPrice),
        amount(i.discount),
        Number(i.taxRate) / 100 + "%",
        amount(i.lineTotal),
      ]);
    if (d.y > 640) d.addPage();
    d.moveDown();
    for (const k of ["subtotal", "discount", "tax", "total"])
      d.fontSize(k === "total" ? 15 : 11)
        .fillColor(k === "total" ? teal : ink)
        .text(
          (k === "total"
            ? "Grand total"
            : k === "discount"
              ? "Discount (−)"
              : k.toUpperCase()) +
            "     " +
            v.currency +
            " " +
            amount(v[k]),
          { align: "right" },
        );
    if (v.notes)
      d.moveDown()
        .fontSize(10)
        .fillColor(ink)
        .text("Notes\n" + v.notes);
    d.end();
  });
}
