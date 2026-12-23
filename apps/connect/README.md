# Amate Connect

[Spanish guide](guide.es.md)

Complete production setup locally first. Choose one stable HTTPS origin for the editor, authentication, live collaboration and OAuth. Update any registered callback URLs when you change it. An invitation controls membership. A network connection controls reachability.

## Local network

```sh
make lan-ips
make connect PROVIDER=lan ORIGIN=https://192.168.1.50
```

Use your server's private address with a DHCP reservation. Allow TCP 443 only from the trusted network. Install the public CA certificate from `.local/amate-lan.crt` on trusted devices after verifying its fingerprint with the operator. Keep the CA private key on the server. Do not forward the port from your router. Devices need network access and certificate trust before opening the QR link.

Use **Share** or **Settings → Invitations**. Email invitations bind the address and role. A pairing URL or QR grants reader access with a separate PIN. Share the PIN through a different channel. Revoke an outstanding invitation if it goes to the wrong person.

## Private or public HTTPS

Store a Tailscale authentication key in `.local/tailscale.key` or a Cloudflare Tunnel token in `.local/cloudflare.token`. Use owner-only permissions. Configure public DNS, HTTPS and access policies with the provider. The Cloudflare origin service is `http://proxy:8080` inside Compose. Use the actual Tailscale hostname assigned to your node. Choose **one** command.

```sh
make connect PROVIDER=tailscale ORIGIN=https://amate.example.ts.net
make connect PROVIDER=cloudflare ORIGIN=https://workspace.example.org
make connect PROVIDER=proxy ORIGIN=https://workspace.example.org
```

For your own reverse proxy, preserve Host, set X-Forwarded-Proto to https, and forward HTTP and WebSockets to the editor on 127.0.0.1:3180. Remote mini apps need a separate isolated origin. See the [server guide](../../deploy/server/README.md).

Use `make disconnect` to return to localhost. Remove independent proxy routes at their source and revoke any unused credentials. Run `make health` to check the installation.

## Separate reading domain

To expose only approved pages, keep the editor private. In **Settings → Publishing** generate the following values with the actual hostname and workspace ID. Add them to `.local/server.env`.

```dotenv
AMATE_PUBLISH_HOST=docs.example.org
AMATE_PUBLISH_WORKSPACE=00000000-0000-4000-8000-000000000001
PUBLISH_PORT=3182
```

Repeat your current startup command. Point DNS at your HTTPS proxy. Preserve Host and set X-Forwarded-Proto to https. Forward only the reading hostname to 127.0.0.1:3182 and disable shared caching. Do not route this hostname to the editor. Enable and publish explicitly in Settings. Verify in a private browser that /app, /api/workspaces and /mcp return 404. A workspace ID restricts this hostname to one workspace. Omitting it allows other workspace administrators to publish under their own /help paths.

Independent reading sites remain configured when Connect changes. Disable a site to pause access or withdraw all copies to remove their public comments and site settings. Originals remain in the workspace.
