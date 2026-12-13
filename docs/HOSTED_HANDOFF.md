# Hosted campaign dashboard

The operator opens the public HTTPS link and signs in with a Campaign Manager account. They can import recipients, create a campaign, send a test, launch it, and track results from the dashboard. The server processes queued messages after the browser closes.

## Server setup

On a Linux host that supports Docker, build the image from the repository root.

```sh
docker build -t bulk-email .
```

Provide a persistent PostgreSQL database reachable from the container. Set `DATABASE_URL`, a fresh random `JWT_SECRET` of at least 32 characters, `FRONTEND_URL` to the public HTTPS origin, and the organization's `PHYSICAL_POSTAL_ADDRESS` and `COMPANY_NAME` through the host's secret and environment settings. The database queue and embedded worker are enabled by default.

For a new database, initialize the schema from the image with `npx --no-install prisma db push` as a one-off command. For an existing database, take a backup and review schema changes before applying them. Rotate or remove any accounts created with the development seed's published passwords before exposing the app.

Run `npx --no-install tsx scripts/create-hosted-user.ts` as a one-off command from the same image with `ACCOUNT_EMAIL`, `ACCOUNT_NAME`, and `ACCOUNT_PASSWORD` injected securely. Set `ACCOUNT_ROLE=ADMIN` for the setup account. Create the operator's separate account with `ACCOUNT_ROLE=MANAGER`. Remove the account provisioning secrets after use.

Run one always-on app instance behind the host's HTTPS reverse proxy. Route the same origin to the container's port 4000, or to its configured `PORT`. Keep that port private. Set `TRUST_PROXY_HOPS=1` when there is exactly one trusted proxy between the browser and the app. Use `/api/v1/system/health` for the health check.

Sign in as the administrator and configure the verified sender and email provider under **Providers**. Configure the provider's bounce and complaint callbacks where supported. Before sharing the link, sign in as the manager and launch a small internal pilot. Verify delivery, processing after closing the browser, and the public unsubscribe link.
