import { api, finish } from "../../shared/http.js";
import { Store } from "../../shared/db.js";
import { migrations } from "./migrations/schema.js";
import { InvoiceModel } from "./models/invoice.model.js";
import { PaymentModel } from "./models/payment.model.js";
import { OrderClient } from "./services/orderClient.service.js";
import { InvoiceService } from "./services/invoice.service.js";
import { InvoiceController } from "./controllers/invoice.controller.js";
import { invoiceRoutes } from "./routes/invoice.routes.js";
export function invoices(
  path: string,
  origin: string,
  url: string,
  timeout: number,
) {
  const db = new Store(path, migrations, 4002);
  const service = new InvoiceService(
    db,
    new InvoiceModel(db),
    new PaymentModel(db),
    new OrderClient(url, timeout),
  );
  const app = api(db, origin);
  app.use("/api/v1", invoiceRoutes(new InvoiceController(service)));
  return { app: finish(app), db };
}
