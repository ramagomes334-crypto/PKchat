import { auth } from './firebase';

function getApiBase(): string {
  return (((import.meta as any).env?.VITE_UPLOAD_API_URL as string) || '').replace(/\/$/, '');
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus masuk terlebih dahulu untuk memakai PK AI.');
  const token = await user.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

export async function askPkAiChat(
  message: string,
  history: { role: 'user' | 'model'; text: string }[]
): Promise<string> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${getApiBase()}/api/ai/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message, history }),
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error('Server PK AI tidak merespons. Fitur AI memerlukan server backend aktif.');
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal menghubungi PK AI');
  }
  return data.reply;
}

export async function runPkAiAssist(params: {
  mode: 'smart-reply' | 'polish' | 'casual' | 'translate-en' | 'translate-id' | 'summarize' | 'status-caption';
  text?: string;
  messages?: { sender: string; text: string }[];
}): Promise<{ result?: string; suggestions?: string[] }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${getApiBase()}/api/ai/assist`, {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error('Server PK AI tidak merespons. Fitur AI memerlukan server backend aktif.');
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal memproses bantuan AI');
  }
  return data;
}
