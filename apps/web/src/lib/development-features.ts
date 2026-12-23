function enabled(value: string | undefined) {
  return value ? value === 'true' : process.env.NODE_ENV === 'development';
}

export const appleSignInEnabled = () => enabled(process.env.AUTH_APPLE_ENABLED);
export const scribaSubscriptionsEnabled = () => process.env.SCRIBA_SUBSCRIPTIONS_ENABLED !== 'false';
