export default defineNuxtRouteMiddleware(async (to) => {
  const nuxtApp = useNuxtApp();
  const { authenticated, initialized, checkAuth } = useAuth();

  // Reuse the SSR-verified session during initial client hydration to avoid
  // a redundant /api/session round-trip on first load.
  if (
    import.meta.client &&
    nuxtApp.isHydrating &&
    nuxtApp.payload.serverRendered &&
    initialized.value
  ) {
    if (!authenticated.value && to.path !== '/') {
      return navigateTo('/', { replace: true });
    }
    if (authenticated.value && to.path === '/') {
      return navigateTo('/dashboard', { replace: true });
    }
    return;
  }

  try {
    const session = await checkAuth();

    if (!session && to.path !== '/') {
      return navigateTo('/', { replace: true });
    }

    if (session && to.path === '/') {
      return navigateTo('/dashboard', { replace: true });
    }
  } catch (error) {
    console.error('Authentication check failed:', error);
    if (to.path !== '/') {
      return navigateTo('/', { replace: true });
    }
  }
});
