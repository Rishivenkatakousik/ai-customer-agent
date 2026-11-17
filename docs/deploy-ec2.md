# Deploying to AWS EC2

The production stack (`docker-compose.prod.yml`) runs on a single Linux host with Docker.
Caddy terminates HTTPS and obtains its certificate from Let's Encrypt automatically.
Postgres, Redis, the AI service and the backend's internal API are never exposed.

```
internet ──443──> Caddy ──> frontend (Next.js)
                     └────> backend /api/*  ──> ai-service ──> OpenAI
                                 │                  │
                                 └──── postgres + redis ┘   (internal network only)
```

## 1. Create the instance

| Setting | Value |
|---|---|
| AMI | Ubuntu Server 24.04 LTS (64-bit, x86 or Arm) |
| Instance type | `t3.medium` (2 vCPU, 4 GB) or larger. The image builds need about 3 GB of memory. |
| Storage | 30 GB gp3 |
| Security group, inbound | 22 from **your IP only**; 80 and 443 from anywhere |

Allocate an **Elastic IP** and attach it, so the address survives restarts.

## 2. Point a domain at it

Create a DNS `A` record such as `support.example.com` pointing to the Elastic IP. Wait until
`dig +short support.example.com` returns that IP. Caddy cannot obtain a certificate before it does.

## 3. Install Docker

```bash
ssh ubuntu@support.example.com
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && exit   # log in again for the group to apply
```

## 4. Get the code and configure it

```bash
git clone <your repository URL> customer-support-agent
cd customer-support-agent
cp .env.example .env
chmod 600 .env
```

Edit `.env`. Every `change-me` value must be replaced:

```bash
openssl rand -hex 32   # run once for each secret below
```

| Setting | Value |
|---|---|
| `POSTGRES_PASSWORD`, `AI_SERVICE_DB_PASSWORD` | Two different random values |
| `JWT_SECRET`, `DELEGATION_JWT_SECRET`, `SERVICE_TOKEN` | Three different random values (32+ characters) |
| `OPENAI_API_KEY` | Your key. Set a monthly spend limit for it in the OpenAI dashboard. |
| `SITE_ADDRESS` | `support.example.com` |
| `PUBLIC_URL` | `https://support.example.com` |
| `LOG_LEVEL` | `info` |

The compose file builds the database URLs from these values itself. `DATABASE_URL`, `AI_DATABASE_URL`, the ports and the `*_URL` settings in `.env` are only used for local development.

**Alternative to a `.env` file on disk:** keep the values in AWS Systems Manager Parameter Store
(SecureString) and write `.env` at boot with `aws ssm get-parameters-by-path --with-decryption`,
using an instance role that may read only that path.

## 5. Start it

```bash
docker compose -f docker-compose.prod.yml up -d --build --wait
```

This builds the images, starts Postgres and Redis, runs the database migrations once, and
then starts the backend, AI service, frontend and Caddy. Open `https://support.example.com`.

To load the demo shop and the sample policies (optional; it **replaces** all shop data):

```bash
docker compose -f docker-compose.prod.yml --profile seed run --rm seed
```

For a real deployment, skip the seed. Create your admin account instead. The password is
read without echoing, so it stays out of your shell history:

```bash
read -rs ADMIN_PASSWORD && export ADMIN_PASSWORD     # type the password, then Enter
docker compose -f docker-compose.prod.yml run --rm --no-deps -e ADMIN_PASSWORD backend \
  node dist/db/createAdmin.js you@example.com "Your Name"
unset ADMIN_PASSWORD
```

Then sign in and upload your policy documents under **Knowledge base**.

## 6. Operate it

| Task | Command |
|---|---|
| Status | `docker compose -f docker-compose.prod.yml ps` |
| Logs (JSON lines) | `docker compose -f docker-compose.prod.yml logs -f --tail 100 backend ai-service` |
| Deploy a new version | `git pull && docker compose -f docker-compose.prod.yml up -d --build --wait` |
| Restart one service | `docker compose -f docker-compose.prod.yml restart ai-service` |
| Back up the database | `docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U support_app support \| gzip > backup-$(date +%F).sql.gz` |

Every request carries an `X-Request-ID` through the frontend, backend and AI service. Error
responses include it as `requestId`, so a customer's error can be found in the logs of every
service with one search.

**Backups.** Run the `pg_dump` above nightly from cron and copy the file off the instance
(for example to S3). The uploaded documents live in the `uploads` volume; they can be
re-uploaded, but back that volume up too if re-uploading would be inconvenient.

**Rotating the session secret.** Set `JWT_SECRET_PREVIOUS` to the current `JWT_SECRET`,
set a new `JWT_SECRET`, and redeploy. Remove `JWT_SECRET_PREVIOUS` after `JWT_EXPIRES_IN`
(7 days by default). Nobody is logged out.

## Hardening checklist

- [ ] SSH open to your IP only, or closed in favour of AWS Systems Manager Session Manager
- [ ] `sudo apt install unattended-upgrades` for automatic security updates
- [ ] OpenAI spend limit set on the account
- [ ] Nightly database backups copied off the host, and a restore tested once
- [ ] `LANGSMITH_TRACING=false` unless you have agreed to send conversations to LangSmith
