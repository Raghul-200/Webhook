import { events } from "../../shared/bridge.js";
import { api, finish } from "../../shared/http.js";
import { Store } from "../../shared/db.js";
import { migrations } from "./migrations/schema.js";
import { InvoiceModel } from "./models/invoice.model.js";
import { PaymentModel } from "./models/payment.model.js";
import { InvoiceService } from "./services/invoice.service.js";
import { InvoiceController } from "./controllers/invoice.controller.js";
import { invoiceRoutes } from "./routes/invoice.routes.js";
export function invoices(
  path: string,
  origin: string,
  config?: NodeJS.ProcessEnv,
) {
  const db = new Store(path, migrations, 4002);
  const hooks = events(db, "invoice", config);
  const service = new InvoiceService(
    db,
    new InvoiceModel(db),
    new PaymentModel(db),
    hooks,
  );
  const app = api(db, origin, (server) =>
    hooks?.mount(server, (order) => service.createDraft(order)),
  );
  app.use("/api/v1", invoiceRoutes(new InvoiceController(service)));
  return { app: finish(app), db, hooks };
}
