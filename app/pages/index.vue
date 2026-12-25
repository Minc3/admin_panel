<template>
  <main class="container">
    <div class="login-container">
      <div class="login-card">
        <div class="login-header">
          <h1>Please sign in to continue</h1>
        </div>

        <form class="login-form" @submit.prevent="handleLogin">
          <div class="form-group">
            <label for="username">Username or Email</label>
            <input
              id="username"
              v-model="loginForm.username"
              type="text"
              autocomplete="username"
              placeholder="Enter your username or email"
              required
              :disabled="isLoading"
            />
          </div>

          <div class="form-group">
            <label for="password">Password</label>
            <input
              id="password"
              v-model="loginForm.password"
              type="password"
              autocomplete="current-password"
              placeholder="Enter your password"
              required
              :disabled="isLoading"
            />
          </div>

          <button type="submit" class="login-button" :disabled="isLoading">
            {{ isLoading ? 'Signing In...' : 'Sign In' }}
          </button>

          <p v-if="errorMsg" class="error-message" role="alert">
            {{ errorMsg }}
          </p>
        </form>
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
const { login } = useAuth();

const isLoading = ref(false);
const errorMsg = ref('');

const loginForm = reactive({
  username: '',
  password: '',
});

function getStatusCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null) {
    const err = error as { statusCode?: number; response?: { status?: number } };
    return err.statusCode ?? err.response?.status;
  }
  return undefined;
}

const handleLogin = async () => {
  if (isLoading.value) {
    return;
  }

  const trimmedUsername = loginForm.username.trim();
  if (!trimmedUsername || !loginForm.password) {
    errorMsg.value = 'Please enter both username and password';
    return;
  }

  errorMsg.value = '';
  isLoading.value = true;

  try {
    await login(trimmedUsername, loginForm.password);
    loginForm.password = '';
    await navigateTo('/dashboard', { replace: true });
  } catch (error: unknown) {
    const status = getStatusCode(error);
    if (status === 429) {
      errorMsg.value = 'Rate limited. Please try again later';
    } else if (status === 400 || status === 401) {
      errorMsg.value = 'Authentication failed';
    } else {
      errorMsg.value = 'Failed to login. Please try again';
    }
  } finally {
    isLoading.value = false;
  }
};
</script>

<style scoped>
.container {
  background: linear-gradient(135deg, #f5f7fa 0%, #c3cfe2 100%);
  min-height: 100vh;
  width: 100%;
  margin: 0;
  padding: 0;
}

.login-container {
  padding: 8vh 1rem 2rem;
  display: flex;
  justify-content: center;
}

.login-card {
  background: white;
  padding: 2rem;
  border-radius: 12px;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.1);
  width: 100%;
  max-width: 400px;
}

.login-header {
  text-align: center;
  margin-bottom: 2rem;
}

.login-header h1 {
  color: #2c3e50;
  font-size: 1.8rem;
  margin-bottom: 0.5rem;
}

.form-group {
  margin-bottom: 1.5rem;
}

.form-group label {
  display: block;
  margin-bottom: 0.5rem;
  color: #2c3e50;
  font-size: 0.9rem;
}

.form-group input {
  width: 100%;
  padding: 0.75rem;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  transition: border-color 0.2s;
  outline: none;
  box-sizing: border-box;
}

.form-group input:focus {
  border-color: #3498db;
}

.login-button {
  width: 100%;
  padding: 0.75rem;
  background-color: #3498db;
  color: white;
  border: none;
  border-radius: 6px;
  font-size: 1rem;
  cursor: pointer;
  transition: background-color 0.2s;
}

.login-button:hover:not(:disabled) {
  background-color: #2980b9;
}

.login-button:disabled {
  background-color: #95a5a6;
  cursor: not-allowed;
}

.error-message {
  color: #e74c3c;
  text-align: center;
  margin-top: 1rem;
  font-size: 0.9rem;
}
</style>
