import { events } from "../../shared/bridge.js";
import { api, finish } from "../../shared/http.js";
import { Store } from "../../shared/db.js";
import { migrations } from "./migrations/schema.js";
import { OrderModel } from "./models/order.model.js";
import { CustomerModel } from "./models/customer.model.js";
import { OrderService } from "./services/order.service.js";
import { CustomerService } from "./services/customer.service.js";
import { OrderController } from "./controllers/order.controller.js";
import { CustomerController } from "./controllers/customer.controller.js";
import { orderRoutes } from "./routes/order.routes.js";
import { customerRoutes } from "./routes/customer.routes.js";
export function orders(
  path: string,
  origin: string,
  config?: NodeJS.ProcessEnv,
) {
  const db = new Store(path, migrations, 4001);
  const hooks = events(db, "order", config);
  const customers = new CustomerModel(db);
  const orders = new OrderModel(db, customers);
  const customerController = new CustomerController(
    new CustomerService(db, customers),
  );
  const orderController = new OrderController(
    new OrderService(db, orders, customers, hooks),
  );
  const app = api(db, origin);
  app.use("/api/v1/customers", customerRoutes(customerController));
  app.use("/api/v1/orders", orderRoutes(orderController));
  app.get("/api/v1/summary", orderController.summary);
  return { app: finish(app), db, hooks };
}
