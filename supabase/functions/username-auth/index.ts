// Username/password authentication proxy for DarxChat.
// The service-role key stays in the Edge Function environment and is never sent to clients.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY");
const EMAIL_DOMAIN = "login.darxchat.invalid";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" } });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !ANON_KEY) return json({ error: "Konfigurasi autentikasi server belum lengkap." }, 503);
    const body = await req.json();
    const action = body?.action;
    const username = String(body?.username ?? "").trim().toLowerCase();
    const password = String(body?.password ?? "");
    if (!/^[a-z0-9_]{3,24}$/.test(username)) return json({ error: "Username harus 3–24 karakter (huruf kecil, angka, garis bawah)." }, 400);
    if (password.length < 6 || password.length > 128) return json({ error: "Kata sandi harus 6–128 karakter." }, 400);

    const email = username + "@" + EMAIL_DOMAIN;
    const adminHeaders = { apikey: SERVICE_ROLE_KEY, Authorization: "Bearer " + SERVICE_ROLE_KEY, "Content-Type": "application/json" };

    if (action === "register") {
      const check = await fetch(SUPABASE_URL + "/rest/v1/usernames?username=eq." + encodeURIComponent(username) + "&select=username", { headers: adminHeaders });
      if (!check.ok) return json({ error: "Tidak dapat memeriksa username." }, 503);
      if ((await check.json()).length) return json({ error: "Username sudah digunakan." }, 409);

      const created = await fetch(SUPABASE_URL + "/auth/v1/admin/users", {
        method: "POST", headers: adminHeaders,
        body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { username } }),
      });
      const account = await created.json();
      if (!created.ok) return json({ error: account.msg ?? account.message ?? account.error_description ?? "Pendaftaran gagal." }, created.status);

      const profile = await fetch(SUPABASE_URL + "/rest/v1/profiles", {
        method: "POST", headers: { ...adminHeaders, Prefer: "return=minimal" },
        body: JSON.stringify({ id: account.id, username, display_name: String(body?.displayName ?? username).trim().slice(0, 60) || username }),
      });
      const usernameRow = await fetch(SUPABASE_URL + "/rest/v1/usernames", {
        method: "POST", headers: { ...adminHeaders, Prefer: "return=minimal" },
        body: JSON.stringify({ username, user_id: account.id }),
      });
      if (!profile.ok || !usernameRow.ok) {
        await fetch(SUPABASE_URL + "/auth/v1/admin/users/" + account.id, { method: "DELETE", headers: adminHeaders });
        return json({ error: "Gagal menyimpan profil akun. Silakan coba lagi." }, 500);
      }
    } else if (action !== "login") {
      return json({ error: "Aksi tidak dikenal." }, 400);
    }

    const signedIn = await fetch(SUPABASE_URL + "/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: { apikey: ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const session = await signedIn.json();
    if (!signedIn.ok) return json({ error: action === "register" ? "Akun dibuat, tetapi login otomatis gagal. Silakan masuk." : "Username atau kata sandi salah." }, signedIn.status);
    return json({ session });
  } catch {
    return json({ error: "Permintaan tidak valid atau layanan sedang bermasalah." }, 400);
  }
});
