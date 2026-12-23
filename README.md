# Aksara Herbals: deploy guide

1. Put this folder in a GitHub repo and connect it to Netlify (or run `netlify deploy --prod` with the Netlify CLI).
   Netlify installs `@netlify/blobs` automatically from package.json. No external database account is needed.
2. In Netlify: Site settings > Environment variables, add
   - ADMIN_PASSWORD = your admin password (required, choose a strong one)
   - ADMIN_SECRET   = any long random text (signs login tokens)
   - LLM_API_KEY (and optional LLM_BASE_URL, LLM_MODEL) for the chatbot, as before
3. Redeploy, then open https://YOURSITE/#admin and sign in once.
   The first login saves the starting product list to the live database.

Admin: Dashboard, Orders (status, filter, CSV), Products (add/edit/delete/hide/stock/photo upload),
Customers, Messages, Site settings, Policies. All changes are shared and live for every visitor.

Coupons: a default code WELCOME10 (10% off, minimum Rs 299) is created. Manage coupons in Admin > Coupons.
Combos: add products with category "Combo" in Admin > Products; they show in the home page Combos section.
Reviews and the story text are edited in Admin > Reviews and Admin > Site settings.

## Razorpay (online payments)
Add these Netlify environment variables (mark all as secret), then redeploy:
- RAZORPAY_KEY_ID      (starts with rzp_test_ in test mode, rzp_live_ in live mode)
- RAZORPAY_KEY_SECRET
- RAZORPAY_WEBHOOK_SECRET (optional but recommended; same secret you enter when creating the webhook)
Webhook URL (Razorpay Dashboard > Settings > Webhooks): https://YOURSITE/api/rzp-webhook
Events: payment.captured and order.paid.
Without the keys, the site still works: orders are placed without payment and confirmed on WhatsApp.
Orders show "Awaiting payment" until payment is verified, then become "New" with a "Paid online" tag. Stock is reduced only after payment.

## Razorpay keys (Admin > Payments)
Open `/#admin`, sign in, go to **Payments**, paste the Razorpay Key ID and Key Secret and press **Save & verify**.
The keys are checked with Razorpay, then stored encrypted on the server (Netlify Blobs); the secret is never sent back to the browser.
Set `ADMIN_PASSWORD` and `ADMIN_SECRET` in Netlify first. If `ADMIN_SECRET` is changed later, re-enter the keys.
The environment variables above still work as a fallback if nothing is saved in Admin > Payments.
