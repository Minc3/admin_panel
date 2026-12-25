<template>
  <div class="dashboard">
    <header class="dashboard-header">
      <h1>Developer Dashboard</h1>
      <div class="user-info">
        <span v-if="username" class="username">{{ username }}</span>
        <button
          type="button"
          class="logout-btn"
          :disabled="isLoggingOut"
          @click="handleLogout"
        >
          {{ isLoggingOut ? 'Logging out...' : 'Logout' }}
        </button>
      </div>
    </header>

    <main>
      <form class="input-container" @submit.prevent="submit">
        <h2>Git Puller</h2>
        <label for="server-id" class="input-label">Server Identifier</label>
        <input
          id="server-id"
          v-model="serverId"
          type="text"
          class="input-field"
          placeholder="80532d10-e419-45c3-b3ed-b62df716c560"
          :disabled="isSubmitting"
          required
        />
        <p
          v-if="statusMsg"
          :class="['status-message', `status-${statusType}`]"
          role="status"
          aria-live="polite"
        >
          {{ statusMsg }}
        </p>
        <button type="submit" class="submit-btn" :disabled="isSubmitting">
          {{ isSubmitting ? 'Pulling...' : 'Submit' }}
        </button>
      </form>
    </main>
  </div>
</template>

<script setup lang="ts">
type StatusType = 'idle' | 'loading' | 'success' | 'error';

const SERVER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

const { username, logout } = useAuth();

const serverId = ref('');
const statusMsg = ref('');
const statusType = ref<StatusType>('idle');
const isSubmitting = ref(false);
const isLoggingOut = ref(false);

function extractFetchError(error: unknown): {
  statusCode?: number;
  message?: string;
} {
  if (typeof error === 'object' && error !== null) {
    const err = error as {
      statusCode?: number;
      statusMessage?: string;
      data?: { statusMessage?: string; message?: string };
      response?: { status?: number; statusText?: string };
    };
    return {
      statusCode: err.statusCode ?? err.response?.status,
      message:
        err.data?.statusMessage ||
        err.data?.message ||
        err.statusMessage ||
        err.response?.statusText,
    };
  }
  return {};
}

async function submit() {
  if (isSubmitting.value) {
    return;
  }

  const trimmedServer = serverId.value.trim();
  if (!SERVER_ID_PATTERN.test(trimmedServer)) {
    statusType.value = 'error';
    statusMsg.value =
      'Invalid server identifier. Use only letters, numbers, hyphens, and underscores.';
    return;
  }

  isSubmitting.value = true;
  statusType.value = 'loading';
  statusMsg.value = 'Waiting for response...';

  try {
    await $fetch('/api/git-puller', {
      method: 'POST',
      body: { server: trimmedServer },
    });
    statusType.value = 'success';
    statusMsg.value = 'Success';
  } catch (error: unknown) {
    const { statusCode, message } = extractFetchError(error);
    if (statusCode === 401) {
      await navigateTo('/', { replace: true });
      return;
    }
    statusType.value = 'error';
    statusMsg.value =
      statusCode === 429
        ? 'Rate limited. Please try again later.'
        : message || 'Error pulling from git';
  } finally {
    isSubmitting.value = false;
  }
}

async function handleLogout() {
  if (isLoggingOut.value) {
    return;
  }

  isLoggingOut.value = true;
  try {
    const ok = await logout();
    if (ok) {
      await navigateTo('/', { replace: true });
    } else {
      statusType.value = 'error';
      statusMsg.value = 'Failed to log out. Please try again.';
    }
  } finally {
    isLoggingOut.value = false;
  }
}
</script>

<style scoped>
.dashboard {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.dashboard-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem 2rem;
  background-color: #fff;
  border-bottom: 1px solid #e0e0e0;
}

.user-info {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.username {
  color: #555;
  font-size: 0.9rem;
}

.logout-btn {
  padding: 0.5rem 1rem;
  background-color: #f0f0f0;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.logout-btn:hover:not(:disabled) {
  background-color: #e0e0e0;
}

.logout-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.input-container {
  max-width: 600px;
  margin: 2rem auto;
  padding: 2rem;
  background-color: #e7e4e4;
  border-radius: 8px;
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.1);
}

.input-container h2 {
  margin: 0 0 1rem;
  color: #333;
}

.input-label {
  display: block;
  margin-bottom: 0.5rem;
  color: #333;
  font-size: 0.9rem;
}

.input-field {
  width: 100%;
  padding: 12px 16px;
  margin-bottom: 1rem;
  font-size: 1rem;
  border: 1px solid #e0e0e0;
  border-radius: 4px;
  transition: border-color 0.3s;
  box-sizing: border-box;
}

.input-field:focus {
  outline: none;
  border-color: #3498db;
  box-shadow: 0 0 0 2px rgba(52, 152, 219, 0.2);
}

.submit-btn {
  padding: 10px 20px;
  background-color: #3498db;
  color: white;
  border: none;
  border-radius: 4px;
  font-size: 1rem;
  cursor: pointer;
  transition: background-color 0.2s;
}

.submit-btn:hover:not(:disabled) {
  background-color: #2980b9;
}

.submit-btn:disabled {
  background-color: #95a5a6;
  cursor: not-allowed;
}

.status-message {
  margin: 10px 0;
  font-size: 0.9rem;
}

.status-loading {
  color: #2c3e50;
}

.status-success {
  color: #27ae60;
}

.status-error {
  color: #e74c3c;
}
</style>
