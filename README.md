# Malen Group – Farm Produce Ordering App

A simple website where customers order fresh produce and the Malen Group admin manages orders, prices and stock.

**Customers**
- Choose produce and quantities (kilos in 0.5 kg steps; bundles/heads in whole numbers)
- Choose **Delivery** (Fridays, Saturdays, Sundays only) or **Farm pick-up** (any day – the farm is open daily)
- Must pick a preferred **date** and **time slot**
- After ordering, tap **"Send my order on WhatsApp"** – the full order is pre-written and goes to the Malen Group WhatsApp number
- Each order has its own page (`/order/MGXXXXX`) showing its status

**Admin** (`/admin`)
- See all orders, newest first, with a beep + counter when a new order arrives (page refreshes every 20 seconds)
- **✓ Confirm on WhatsApp** – opens WhatsApp to the customer with a ready-made confirmation message and marks the order *Confirmed*
- Change status: New → Confirmed → Out for delivery / Ready for pick-up → Completed (or Cancelled)
- Filter by date/status, search, and print a **packing list** (total kilos/bundles per item for a delivery day)
- **Prices & stock**: change prices, switch items in/out of stock, set quantity available (optional), add or delete produce
- **Settings**: admin WhatsApp number, delivery/pick-up time slots, farm location, delivery fee, minimum order
- **QR code & links**: shop link, admin link, downloadable QR code, printable QR poster

Starting prices (editable in admin):

| Produce | Price |
|---|---|
| Kale (Covo) | Le 50 per bundle |
| Chinese Mustard | Le 50 per bundle |
| Cabbage | Le 40 per head |
| Pepper | Le 120 per kilo |
| Carrot | Le 120 per kilo |
| Cucumber | Le 40 per kilo |
| Tomato | Le 120 per kilo |

---

## Deploy on Render

1. Put this folder in a GitHub repository (e.g. `malen-farm-orders`).
2. In Render: **New → Blueprint** → choose the repository. Render reads `render.yaml` and creates:
   - the web service `malen-farm-orders`
   - a PostgreSQL database `malen-farm-db` (orders, prices and settings are kept here)
3. When asked, fill in:
   - `ADMIN_PASSWORD` – the admin login password (username is `admin`)
   - `ADMIN_WHATSAPP` – the WhatsApp number that receives orders, e.g. `23276123456`
4. Click **Apply**. After a few minutes the app is live at `https://malen-farm-orders.onrender.com` (or similar).
5. Log in at `/admin`, check **Settings**, then open **QR code & links** to download/print the QR code.

> **Important about Render's free plan**
> - A free web service "sleeps" after ~15 minutes without visitors; the first visit after that takes up to a minute to load. The cheapest paid web plan keeps it awake.
> - Render's free PostgreSQL database is time-limited (it expires after a set period – check Render's current limits). **Upgrade the database to a paid plan before then** so you don't lose orders.

### Custom domain (optional)
In Render → your service → **Settings → Custom Domains**, add e.g. `order.malengroup.com`. Then set the environment variable `PUBLIC_URL=https://order.malengroup.com` so the QR code points to your domain. **Re-download the QR code after changing the domain.**

### Automatic WhatsApp alerts to the admin (optional)
By default the customer sends the order to you from their own WhatsApp. To *also* get an automatic WhatsApp message for every order (even if a customer forgets to tap the button), use the free CallMeBot service:
1. Follow the instructions at callmebot.com (WhatsApp API) from the admin phone to get an API key.
2. In Render → Environment, add `CALLMEBOT_APIKEY=<your key>`.

## Environment variables

| Variable | Purpose |
|---|---|
| `ADMIN_USERNAME` | Admin username (default `admin`) |
| `ADMIN_PASSWORD` | Admin password – **required** |
| `ADMIN_WHATSAPP` | Initial WhatsApp number for orders (editable later in Settings) |
| `DATABASE_URL` | PostgreSQL connection (set automatically by `render.yaml`) |
| `SESSION_SECRET` | Signs admin logins (generated automatically) |
| `PUBLIC_URL` | Only needed for a custom domain |
| `CALLMEBOT_APIKEY` | Optional automatic WhatsApp alerts |

## Run on your own computer

```bash
npm install
ADMIN_PASSWORD=test123 ADMIN_WHATSAPP=23276123456 npm start
```
Open http://localhost:3000 (shop) and http://localhost:3000/admin. Without `DATABASE_URL` data is saved to `data/db.json`.

## Photos and icons
Product photos can be added or changed any time in **Admin → Prices & stock** (Change / Add photo). Uploaded photos are saved in the database.

The starting photos and the logo icon are stored as text copies in `assets/` and turned back into image files in `public/` automatically when `npm install` runs (`scripts/build-assets.js`).
