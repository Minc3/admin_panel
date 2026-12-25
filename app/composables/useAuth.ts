interface SessionResponse {
  statusCode: number;
  username: string;
}

export const useAuth = () => {
  const requestFetch = useRequestFetch();
  const authenticated = useState<boolean>('auth', () => false);
  const username = useState<string | null>('auth-username', () => null);
  const initialized = useState<boolean>('auth-initialized', () => false);

  async function checkAuth(): Promise<SessionResponse | null> {
    try {
      const data = await requestFetch<SessionResponse>('/api/session');

      if (data?.username) {
        authenticated.value = true;
        username.value = data.username;
        initialized.value = true;
        return data;
      }

      authenticated.value = false;
      username.value = null;
      initialized.value = true;
      return null;
    } catch {
      authenticated.value = false;
      username.value = null;
      initialized.value = true;
      return null;
    }
  }

  async function login(identifier: string, password: string): Promise<void> {
    const res = await $fetch<{ statusCode: number; username?: string }>(
      '/api/auth',
      {
        method: 'POST',
        body: {
          username: identifier,
          password,
        },
      }
    );
    authenticated.value = true;
    username.value = res.username || identifier.trim().toLowerCase();
    initialized.value = true;
  }

  async function logout(): Promise<boolean> {
    try {
      await $fetch('/api/logout', { method: 'POST' });
      authenticated.value = false;
      username.value = null;
      initialized.value = true;
      return true;
    } catch {
      return false;
    }
  }

  return {
    authenticated: computed(() => authenticated.value),
    username: computed(() => username.value),
    initialized: computed(() => initialized.value),
    checkAuth,
    login,
    logout,
  };
};
