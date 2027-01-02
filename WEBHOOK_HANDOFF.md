# From a microservice to Webhook and back

**The developer** owns the application, configures their own SDK, publishes events and runs the receiving services. **The Webhook operator** hosts the dashboard, API and delivery worker, approves network destinations and monitors delivery.

Once the developer creates a route, the worker forwards each matching event automatically. The operator does not need to write forwarding code for each event or install the developer’s SDK on the Webhook server.

## Follow one payment through the system

The Payment service records a successful payment. The Order service needs the payment ID and order ID to mark the order as paid.

```text
Developer’s Payment service        Your Webhook server         Developer’s Order service
         |                                  |                             |
         | POST /v1/events                  |                             |
         | payment.succeeded.v1 ----------> | authenticate, save, queue   |
         | <---------- 202 + eventId        |                             |
         |                                  | signed POST /receive -----> |
         |                                  |                             | verify signature
         |                                  |                             | update order once
         |                                  | <------------ 204 No Content|
         |                                  | record delivered            |
```

**202 means the server accepted the event.** Delivery runs asynchronously. **204 means the receiver acknowledged it.** The developer should also check the resulting order in their application. If Payment needs a business response, Order can publish a separate event such as `order.confirmed.v1` through a reverse route.

## Private HTTP walkthrough

Suppose the developer already has `service-1` at `http://10.122.116.29:3000/` and `service-2` at `http://10.122.116.29:4000/`. Keep both URLs if the receiver handles `POST /`. Use test data on a trusted development network. HTTP leaves the payload visible in transit. Use HTTPS in production.

1. **Operator** · Confirm the worker can reach the developer’s machine on port 4000 over the LAN or VPN. Ask the developer to select **Request approval** on service-2 in **Service messaging → Services**. In **Admin home → Service approvals → Pending**, check the requester and `http://10.122.116.29:4000/` and select **Approve**. Only the receiver needs approval. The worker picks up changes automatically. Check **Worker → running**.
2. **Developer** · In **Projects → Service messaging → Services**, select **Stage signing secret** on **service-2**. Save the one-time `HB_SIGNING_SECRET` and the displayed destination ID as `HB_DESTINATION_ID` on service-2. Select **I saved it**. Staging on an older connected project creates the missing receiver without replacing the sender’s publish key.
3. **Developer** · Mount the [receiver handler](backend/reference/receiver.mjs) before JSON parsing, or implement its challenge and signed delivery behavior in your own SDK. The saved URL ends in `/`, so use `app.post("/", ...)`. If your service uses `/receive`, register that path before staging. Editing a connected URL resets credentials and incoming routes for that position.
4. **Developer** · Restart service-2 and select **Activate & verify**. The worker sends a fresh challenge to the exact saved URL. The receiver checks the destination ID and returns HTTP 200 with `X-HookBridge-Proof` computed as described below. The worker checks that proof automatically. A plain 200, a successful GET or a publish key alone cannot verify a receiver. If proof fails, fix the path, ID or secret and select **Retry verification**.
5. **Developer** · Once service-2 shows **verified**, open **Routes** and choose **service-1 → demo.ping → service-2**. Select **Add route**. The form is visible before verification and submission stays disabled until a verified, operator-approved receiver is available.
6. **Developer** · Have service-1 explicitly publish `demo.ping` to the operator’s `POST /v1/events` with its existing publish key and a fresh idempotency key. Look for **Activity → delivered → HTTP 204**. HookBridge never polls port 3000 on the developer’s machine.

The sender can use HTTPS to reach the operator even when the receiver uses HTTP. The reference SDK also supports `allowPrivateHttp: true` for a private IP API origin in development. HTTP carries the bearer key in clear text, so use only disposable test credentials on an isolated network. The API still binds to localhost by default. A remote developer needs a reachable proxy or tunnel to the operator API.

## 1. Agree on the addresses and event

Replace these examples with real values. Use a test environment for the first run.

| Who provides it | What to share | Example |
| --- | --- | --- |
| Operator | Dashboard sign-in URL | `https://relay.example.com/webhook/login` |
| Operator | API origin for the SDK | `https://relay.example.com` |
| Developer | Producer name and dashboard address | Payment · `https://payments.example.org/events` |
| Developer | Exact receiver URL that accepts POST | Order · `https://orders.example.org/receive` |
| Developer | Event name and required data | `payment.succeeded.v1` with `paymentId` and `orderId` |

The **publish URL** is on the operator’s server. The **delivery URL** is on the developer’s server. Payment’s registered address identifies its service position. Webhook does not poll it. The developer decides when to publish.

## 2. Operator checklist — prepare the Webhook server

- [ ] Give the developer a reachable HTTPS API origin and dashboard URL. The current Express listener binds to localhost. For different machines, put an HTTPS reverse proxy in front of the API and preserve the authorization and idempotency headers. A friend’s `localhost` points to their own machine.
- [ ] Configure PostgreSQL and session signing with `DATABASE_URL` and `JWT_SECRET`. Give the API and worker the same stable `HB_MASTER_KEY` and receiver allowlist. Keep these server credentials private.
- [ ] Confirm the developer controls the receiver. Once the developer requests approval, review the receiver in **Admin home → Service approvals**. Choose **Approve** or **Reject**. To withdraw access later, open **Approved → Revoke**. Explicit `HB_EGRESS_HOSTS` entries separately allow host-wide access.
- [ ] Start or restart the API and worker. From the Webhook directory use `npm.cmd run dev` for development. For production set `NODE_ENV=production`, run `npm.cmd run build`, then `npm.cmd start`. See the [deployment guide](README.md) for prerequisites.
- [ ] Check `GET /v1/health/live` for API liveness. Check **Admin operations → Delivery worker** separately for **running**. Admin access uses your account UUID in `ADMIN_USER_IDS`. The developer needs only a regular project-owner account.

The worker needs a network route to the receiver. For HTTPS, the certificate must be trusted and match the hostname or IP. A private IP works only if the worker can reach that network. A private address on a friend’s laptop is not reachable across the internet by default. Loopback delivery is blocked.

## 3. Developer checklist — connect the application

1. **Register the services.** Sign in, choose **Create project**, enter the organization and add Payment first, then Order. Select **Next**. Save the one-time project key securely. On an existing project, check the saved addresses before editing. Changing a connected position resets its credentials, receiver settings, incoming routes and queued deliveries.
2. **Complete the applicable domain check.** For a domain or mixed project, use a domain you control. Set `WEBHOOK_SECRET` on its server. Open **Domain verification request**, install the supplied handler and select **Verify**. The server checks `POST https://<domain>/.well-known/webhook-verification` on port 443. It expects HTTP 200 and a JSON proof without redirects. For IP-only setup, leave Domain blank and use only IP addresses in the endpoint list. Look for **DNS not required**. A blank field with a hostname still triggers verification of the first hostname.
3. **Connect the project.** Choose **Done**, then **Projects → Service messaging → Connect services**. Match each ID to its address. In this example Payment is `service-1` and Order is `service-2`.
4. **Configure Payment’s SDK.** Under **Services**, choose **Issue publish key** on Payment. Save it as `HB_API_KEY` on Payment. Set `HB_BASE_URL` to the operator’s API origin. Map these settings to your SDK’s own option names. Never put the key in frontend code.
5. **Configure Order’s SDK.** Select **Request approval** on Order if required. Choose **Stage signing secret** on Order. Save `HB_SIGNING_SECRET` and the displayed `HB_DESTINATION_ID` on Order. Deploy the verification and event handlers at the exact registered path. Select **Activate & verify** and wait for **verified**. This receiver check applies even when DNS is skipped.
6. **Create the route before publishing.** Open **Routes**, select producer `service-1`, enter `payment.succeeded.v1`, select receiver `service-2` and choose **Add route**. Add another route for each additional verified receiver. Registration alone does not subscribe a service.
7. **Trigger publication after the payment is committed.** For reliable publishing, save a pending event with the payment in the same database transaction. Have a background task publish it and record the returned event ID. Reuse the same idempotency key if the response is lost.

The developer can use their own SDK throughout. The following examples describe the HTTP contract it must implement.

## 4. What crosses the network

### Payment → Webhook

```http
POST /v1/events HTTP/1.1
Host: relay.example.com
Authorization: Bearer <payment-publish-key>
Content-Type: application/json
Accept: application/json
Idempotency-Key: payment-PAY-1001-succeeded-v1
```

```json
{
  "event": "payment.succeeded.v1",
  "data": { "paymentId": "PAY-1001", "orderId": "ORD-42" },
  "correlationId": "checkout-42",
  "causationId": null
}
```

The key identifies the project and producer. The server validates the event name, producer permission and registered schema, then stores the event and jobs for matching verified subscriptions. The request and delivery envelope must each fit within 256 KiB. Send only the fields receivers need.

**Webhook → Payment** returns HTTP 202 with a receipt like this.

```json
{ "eventId": "817f5d3e-b61f-4708-8164-cb27bc04b0e2", "status": "accepted" }
```

The same producer retrying the same request with the same key gets the original receipt. Reusing the key with different content returns HTTP 409.

### Webhook → Order

The worker posts to `https://orders.example.org/receive`. Order receives the event details plus the server-generated event ID.

```json
{
  "eventId": "817f5d3e-b61f-4708-8164-cb27bc04b0e2",
  "event": "payment.succeeded.v1",
  "data": { "paymentId": "PAY-1001", "orderId": "ORD-42" },
  "correlationId": "checkout-42",
  "causationId": null
}
```

Order’s SDK must handle two different POST requests on this path.

| Request | How Order responds |
| --- | --- |
| One-time receiver challenge | For `type=hookbridge.challenge`, check the expected destination ID and challenge format. Return HTTP 200 with the proof in `X-HookBridge-Proof`. Never process a challenge as a payment. |
| Signed event | Verify the timestamp and signature over the original bytes before parsing. Commit the event ID and business update together. Return HTTP 204 with an empty body after commit, including for an already committed duplicate. |

**SDK compatibility details**

- Challenge proof is the hex HMAC-SHA256 of `verify.<challengeId>.<nonce>` using the receiver’s signing secret.
- Event headers are `X-HookBridge-Timestamp`, `X-HookBridge-Delivery-Id` and `X-HookBridge-Signature`. Use the same signing secret as UTF-8 bytes. Compute HMAC-SHA256 over the UTF-8 prefix `<timestamp>.<deliveryId>.` followed by the exact raw body bytes. Compare the hex signature in constant time. The reference SDK allows 300 seconds of clock difference.
- Keep the raw body available before JSON middleware. Reformatting the JSON changes the signed bytes. Reject invalid signatures. Return HTTP 503 for a temporary processing failure.
- Deduplicate by `eventId` or a stable business identifier. Automatic retries preserve the delivery ID. Manual replay creates a new delivery ID for the same event. No separate acknowledgement endpoint is needed.

## 5. Run the first test together

| Check | Developer | Operator |
| --- | --- | --- |
| Before sending | Confirm the Order receiver is verified and the route is active. | Confirm the worker is running and the destination is approved. |
| First publish | Use a test payment. Record the HTTP 202 event ID. | Confirm the API accepted the request. |
| First delivery | Match the ID in **Activity** and Order’s logs. Confirm HTTP 204 and exactly one order update. | Check worker health and failed deliveries in **Admin operations**. |
| Duplicate publish | Retry the identical payload with the same key. Expect the same ID and no additional order update. | If troubleshooting, correlate by event ID, delivery ID and time. Never ask for raw keys. |

### If something fails

| Symptom | Next action |
| --- | --- |
| Domain check fails | Developer checks the exact POST route, project key, public HTTPS and redirects. |
| Receiver stays pending | Operator checks worker connectivity, approval and TLS. Developer checks the destination ID and proof, then selects **Retry verification**. |
| Publish returns 401, 403 or 404 | Developer checks the key, authorized producer and registered event name respectively. |
| HTTP 202 but no matching route | Developer checks the producer, event name, filters and verified subscription. Adding a route later does not create a missing job for a past event. Publish a fresh test event. |
| Delivery retries or reaches a dead letter | Developer fixes the receiver first. The default policy allows up to five total attempts for retryable failures. Either the owner in **Activity** or the operator in **Admin operations** can replay a failed delivery with a reason. Coordinate one replay and verify the order was updated only once. |

## Reference files in this project

- [Developer and operator setup](README.md)
- [Domain, IP and port configuration](SERVICE_TARGETS.md)
- [Full SDK and API contract](backend/reference/HookBridge_Backend_Handover.md)
- [Reference SDK](backend/reference/hookbridge.mjs) and [receiver challenge handler](backend/reference/receiver.mjs)
