
// NODE_ENV describes the Next.js build, including prebuilt development images.
export function serverMode(): 'development' | 'production' {
  return process.env.AMATE_MODE === 'development' ? 'development' : 'production';
}

// Only public, displayable configuration crosses the server/client boundary.
export function communitySettings() {
  const provider = process.env.AMATE_CONNECT_PROVIDER;
  const remote = process.env.BETTER_AUTH_URL?.startsWith('https://') === true;
  const mailPort = process.env.AMATE_MAIL_PORT;
  return {
    database: process.env.AMATE_DATABASE || 'postgres',
    provider: !remote ? 'local' : provider === 'lan' || provider === 'tailscale' || provider === 'cloudflare' ? provider : 'proxy',
    inviteOnly: remote,
    mailbox: !remote && serverMode() === 'development' && mailPort && /^\d+$/.test(mailPort)
      ? 'http://127.0.0.1:' + mailPort : null,
  };
}
