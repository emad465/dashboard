# Dashboard API Gateway

An edge-powered API gateway that acts as a Backend-for-Frontend (BFF) layer for the admin dashboard.

## Architecture

```
┌──────────┐      ┌─────────────────┐      ┌──────────────────┐
│  Client   │ ──▶  │  API Gateway     │ ──▶  │  Backend Service  │
│ (Browser) │ ◀──  │  (Edge Runtime)  │ ◀──  │  (Microservice)   │
└──────────┘      └─────────────────┘      └──────────────────┘
```

All client requests are routed through this gateway, which handles:

- **CORS** – configurable allowed origins
- **Request logging** – structured JSON logs with request IDs
- **Header sanitisation** – strips hop-by-hop and internal headers
- **Security headers** – adds `nosniff`, `DENY` framing, HSTS
- **Health checks** – `/healthz` and `/_health` endpoints

## Setup

### Environment Variables

| Variable              | Required | Description                                           | Example                            |
|-----------------------|----------|-------------------------------------------------------|------------------------------------|
| `BACKEND_SERVICE_URL` | **Yes**  | Base URL of the upstream backend service              | `https://internal-api.example.com` |
| `GATEWAY_TOKEN`       | No       | Shared secret sent to the backend as `x-gateway-token`| `sk_live_abc123`                   |
| `ALLOWED_ORIGINS`     | No       | Comma-separated CORS origins (default: `*`)           | `https://app.example.com`          |
| `ROUTE_PREFIX`        | No       | URL prefix for proxied routes (default: `/api/v1`)    | `/api/v1`                          |
| `LOG_LEVEL`           | No       | Minimum log level (default: `info`)                   | `debug`                            |

### Deployment

```bash
# Install Vercel CLI
npm i -g vercel

# Set environment variables
vercel env add BACKEND_SERVICE_URL

# Deploy
vercel --prod
```

### Local Development

```bash
vercel dev
```

### Endpoints

| Path              | Description                |
|-------------------|----------------------------|
| `/`               | Landing / status page      |
| `/healthz`        | Health check (JSON)        |
| `/_health`        | Health check (JSON)        |
| `/api/v1/**`      | Proxied to backend service |

Any path outside `/api/v1/` returns a `404` JSON error.

## License

MIT
