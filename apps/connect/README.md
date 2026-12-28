# Amate Connect

Connect lets other devices and agents reach your [Amate Server](../../deploy/server/README.md). Server continues to hold documents, files, accounts and permissions. You can run Amate on the host without Connect.

| Who needs access? | Connection | What you need |
| --- | --- | --- |
| Only people and agents on this computer | [Local access](#return-to-local-access) | The default installation |
| Household members on trusted Wi-Fi | [LAN](#local-network) | A stable private IPv4 address and certificate trust on each device |
| Members of a private network | [Tailscale](#tailscale) | A tailnet with HTTPS enabled |
| People outside your network | [Cloudflare Tunnel](#cloudflare-tunnel) | A tunnel and public hostname |
| Users of your own HTTPS infrastructure | [Reverse proxy](#your-own-reverse-proxy) | A domain, TLS and WebSocket forwarding |
| Readers of selected pages only | [Separate reading domain](#separate-reading-domain) | A second HTTPS hostname and proxy route |

## Before connecting

1. Run `make server` from the repository root, configure [email](../../deploy/server/README.md#email), activate your first account on [localhost](http://localhost:3180) and run `make health`.
2. In setup or **Settings → Amate Connect**, select **Set up remote access**. Choose one stable HTTPS origin for the editor, OAuth, `/collab` and `/mcp`. Use a private IPv4 address for LAN or a lowercase hostname for the other providers. Omit the port, path and trailing slash.
3. A workspace administrator can save a preference and copy the suggested command. The server operator runs it on the host to change access for the installation. Store tunnel credentials in private files, one credential per file. Keep them out of shell history and Git.
4. Check existing invitation links and published pages before making an origin reachable. Connect uses production mode and stops Mailpit. Remote registration requires an invitation. Keep database, mail and monitoring ports private.

After changing the origin, sign in again, update registered callbacks, reauthorize agents and create invitations for the new URL. Network access alone grants no document permissions.

## Local network

Run `make lan-ips` on the server. Choose the address of the trusted home interface and reserve it on your router. Check the interface carefully if you use a VPN or have multiple networks. Leave TCP port 443 free on this address.

Limit incoming TCP 443 to your trusted network using a firewall that covers Docker traffic. Isolate guests and avoid router port forwarding. Docker binds the chosen private address. Caddy checks the host and peer address. Routers, VPNs and Docker Desktop may replace the original peer address.

In **Settings → Amate Connect → Change connection → Set up remote access**, select **Local network (LAN)**. Use the address from the previous step in place of the example.

```sh
make connect PROVIDER=lan ORIGIN=https://192.168.1.50
```

You can omit `ORIGIN` when Amate detects exactly one address. Leave the host running. Other devices need a browser and trust in the certificate authority (CA).

1. [Caddy](https://caddyserver.com/docs/automatic-https) creates and renews certificates. Connect checks TLS and MCP identity inside Docker and stops the LAN connector if validation fails.
2. Transfer **only the public certificate** `.local/amate-lan.crt` over a trusted channel. Compare its fingerprint with the one shown by the operator. To print it again, run `openssl x509 -in .local/amate-lan.crt -noout -fingerprint -sha256`.
3. Install the root certificate on each device you administer, including the server if you browse there. Trust applies beyond Amate. Protect the Docker host and the private keys in `lan-pki`. Never share that volume. Remove trust from every device when retiring the CA or if the keys are compromised.
4. Open the HTTPS origin on each device. Resolve certificate warnings before proceeding. Some MCP clients decline private roots. Consider Tailscale or a proxy with a recognized certificate in that case. Embedded apps use the same private HTTPS endpoint by default.

If the address changes, update the reservation and run the command with the new origin.

## Invite household members

Choose the workspace carefully. A reader can see all content available to that role. Create a separate family workspace if your personal workspace contains private documents. Review published pages as well.

Open **Settings → Members and invitations** as a workspace administrator.

| Method | How it works |
| --- | --- |
| Email | Bind the invitation to an address and role. It expires in seven days. Existing users must sign in with the invited account. Manage the role or cancel the invitation from the pending list. |
| Link or QR code | Issue a single-use reader invitation valid for 15 minutes. Share the eight-digit PIN in person or over a separate channel. Anyone with both secrets can redeem it. |

Only one pairing invitation can be active per workspace. The link and PIN appear once. Avoid screenshots containing both. The server allows five checks, including preview and acceptance. Revoke a lost link before creating a replacement. Revocation leaves existing memberships intact.

Recipients enter the PIN and review the workspace. They can sign in in a separate tab and return, or create a local account with a password. Use a pending email invitation to retain its assigned role. Local accounts have no email recovery and never merge by display name. Administrators can adjust roles after joining. Legacy reusable links are disabled. Email invitations remain valid until accepted, revoked or expired.

## Tailscale

Enable MagicDNS and HTTPS in your tailnet. Choose an unused node name and store its authentication key in `.local/tailscale.key`. Substitute the node's DNS name.

```sh
chmod 600 .local/tailscale.key
make connect PROVIDER=tailscale ORIGIN=https://amate.example.ts.net
```

The [Tailscale container](https://tailscale.com/docs/features/containers/docker/docker-params) keeps its network identity in a dedicated volume. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) terminates HTTPS on the node. Funnel stays disabled. If the assigned name differs, Connect stops the connector and reports the actual name. Check that your access rules allow the browser and agent to reach it.

## Cloudflare Tunnel

Create a managed tunnel and a [published application route](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/) to `http://proxy:8080` inside Compose. Preserve the public Host header, require HTTPS at the edge and disable caching of authenticated responses. Store only the [tunnel token](https://developers.cloudflare.com/tunnel/reference/run-parameters/) in `.local/cloudflare.token`.

```sh
chmod 600 .local/cloudflare.token
make connect PROVIDER=cloudflare ORIGIN=https://workspace.example.org
```

The hostname may be reachable from the Internet. Cloudflare terminates HTTPS and processes traffic. If you add an access policy, verify that the MCP client can complete discovery and authorization through it.

## Your own reverse proxy

Terminate TLS on the same host. Forward traffic to `http://127.0.0.1:3180`, preserve `Host` and `Authorization`, set `X-Forwarded-Proto: https` and allow WebSocket upgrades at `/collab`. Pass `/.well-known/`, `/api/auth/` and `/mcp` through without redirects or rewrites.

```sh
make connect PROVIDER=proxy ORIGIN=https://workspace.example.org
```

### Embedded apps

LAN, Tailscale and an existing Tailscale Serve proxy at `https://node.tailnet.ts.net` work without another domain. After upgrading, repeat the same Connect command. Keep the endpoint private (Serve only, never Funnel). Preserve the Host and Sec-Fetch headers. Use a current browser. No additional ports need to be exposed.

The gateway strips credentials from iframe requests to `/_amate/apps/run`. A local service returns only the fixed bootstrap. App code runs in the device browser in an opaque sandbox enforced by both the iframe and the response policy. The editor checks the opaque origin before sending code. This mode relies on browser sandboxing instead of a separate site. A Tailscale hostname alone does not prove that access is private.

For public deployments or additional site isolation, set `AMATE_APP_ORIGIN` to a second HTTPS site on a different registrable domain in `.local/server.env`. Forward its host header and traffic to `http://127.0.0.1:3181` (adjust for `AMATE_APP_PORT`). Keep authentication cookies separate and repeat the Connect command.

## Verify an agent

Run `make health` on the server. Check DNS and certificate trust from a device on the agent's network using your own hostname.

```sh
curl -fsS https://workspace.example.org/.well-known/oauth-protected-resource/mcp
```

In **Settings → Agents → Connect new**, copy the URL ending in `/mcp`. Choose MCP Streamable HTTP with OAuth in Dots, Duet, Muse or another compatible client. Authorize only the required workspaces. Check `whoami` and `list_workspaces`. You can revoke individual connections from agent settings.

## Return to local access

Choose **This computer only** and run the following commands on the host.

```sh
make disconnect
make health
```

This stops Compose-managed connectors and returns the editor to localhost with its existing data. Remove any independent proxy route yourself. Revoke unused grants, tunnel credentials and node identities at the provider. To reconnect after `make down`, repeat the original `make connect` command.

## Separate reading domain

A reading domain can expose approved pages while the editor stays on localhost, LAN or Tailscale. If the editor already has a public route, a reading domain leaves that route in place.

1. In **Settings → Publishing → Separate reading domain**, enter a hostname distinct from the editor. Copy the generated block into `.local/server.env`. Replace the example UUID to reserve the hostname for one workspace.

   ```dotenv
   AMATE_PUBLISH_HOST=docs.example.org
   AMATE_PUBLISH_WORKSPACE=00000000-0000-4000-8000-000000000001
   PUBLISH_PORT=3182
   ```

2. Repeat `make server` or your current Connect command. Choose another free port if the development landing site occupies 3182.
3. Configure DNS and send this hostname exclusively to `http://127.0.0.1:3182` through an HTTPS proxy on the host. Preserve `Host`, overwrite `X-Forwarded-Proto` with `https` and disable shared caching. Port 3180 exposes the full editor and must stay outside this route.
4. Select the destination in **Settings → Publishing**, review access, enable the site and publish a page. In a private window, verify that the home page works and that `/app`, `/api/workspaces` and `/mcp` return 404.

With `AMATE_PUBLISH_WORKSPACE` set, the root redirects to that workspace's home page. Without it, other workspace administrators can enable sites under `/help/<workspace-id>`. The reading domain accepts site passwords and keeps account and comment routes closed.

Disable the destination to suspend access. To remove it, also remove the proxy route and environment settings, then repeat the startup command. Changing the Connect provider or running `make disconnect` preserves an independently configured reading domain.
