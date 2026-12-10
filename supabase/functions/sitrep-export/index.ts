const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-api-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

// Read-only export for trusted server-to-server integrations. Callers present a
// single shared secret (SITREP_EXPORT_KEY) instead of a Supabase user session.
// The Apps Script URL/token stay server-side, same as sitrep-data.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  if (req.method !== "GET" && req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const exportKey = Deno.env.get("SITREP_EXPORT_KEY");
    if (!exportKey) {
      return json({ error: "SITREP_EXPORT_KEY not configured" }, 500);
    }

    const given = req.headers.get("x-api-key") ?? "";
    if (!given || given !== exportKey) {
      return json({ error: "Unauthorized" }, 401);
    }

    const apiUrl = Deno.env.get("SITREP_API_URL");
    const apiToken = Deno.env.get("SITREP_API_TOKEN");
    if (!apiUrl || !apiToken) {
      return json({ error: "SITREP backend not configured" }, 500);
    }

    let action = "sitreps";
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({} as Record<string, unknown>));
      action = String((body as Record<string, unknown>).action || "sitreps");
    } else {
      action = new URL(req.url).searchParams.get("action") || "sitreps";
    }

    if (action !== "sitreps") {
      return json({ error: "Unsupported action. Use action: \"sitreps\"." }, 400);
    }

    const tokenParam = "token=" + encodeURIComponent(apiToken);

    // Fetch the main sitrep rows, then the responder log (sequential to avoid
    // concurrent Apps Script cold starts), same shape as sitrep-data.
    const sitrepsRes = await fetch(apiUrl + "?action=sitreps&" + tokenParam);
    const sitrepsText = await sitrepsRes.text();
    let sitrepsData: { ok?: boolean; rows?: unknown; error?: string };
    try {
      sitrepsData = JSON.parse(sitrepsText);
    } catch (_) {
      return json({ error: "Non-JSON response from backend" }, 502);
    }
    if (!sitrepsData.ok) {
      return json({ error: sitrepsData.error || "Failed to load sitreps" }, 502);
    }

    let logData: { ok?: boolean; rows?: unknown } = {};
    try {
      const logRes = await fetch(apiUrl + "?" + tokenParam);
      logData = JSON.parse(await logRes.text());
    } catch (_) {
      logData = {};
    }

    return json({
      ok: true,
      rows: sitrepsData.rows || [],
      log: (logData && logData.ok && logData.rows) || [],
    });
  } catch (err) {
    return json({ error: (err && (err as Error).message) || "Sitrep export failed." }, 500);
  }
});
