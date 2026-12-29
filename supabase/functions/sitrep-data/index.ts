import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Authenticated proxy for the SITREP app. Only admin/operator accounts may use
// it. All calls to the Apps Script backend carry the SITREP_API_TOKEN so the
// sheet stays closed to anyone who finds the Apps Script URL.
// Also serves the DB-backed team roster (action "roster") for the form's
// SIC / Operator / Driver / Responder dropdowns.

const INACTIVE_STATUSES = new Set(["Reassigned", "Resigned", "Terminated"]);
const TEAM_NAMES = ["Alpha", "Bravo", "Charlie"];
const ROSTER_ROLE_KEYS = ["sic", "operator", "drivers", "responders"];
const DB_TO_ROSTER_ROLE: Record<string, string> = {
  sic: "sic",
  operator: "operator",
  driver: "drivers",
  responder: "responders",
};

function cleanNamePart(v: unknown): string {
  return String(v || "").replace(/,/g, " ").replace(/\s+/g, " ").trim();
}

// "First M. Last" with commas stripped and Jr./Sr. normalized (e.g. last_name
// "Carale, Jr." -> "Carale Jr."), matching the names stored in SITREP records.
function formatRosterName(e: Record<string, unknown>): string {
  const first = cleanNamePart(e.first_name);
  const m = cleanNamePart(e.middle_name).replace(/\./g, "");
  const last = cleanNamePart(e.last_name).replace(
    /\s*,?\s*\b(jr|sr)\b\.?\s*$/i,
    (_: string, s: string) => " " + (s.toLowerCase() === "jr" ? "Jr." : "Sr.")
  );
  const middle = m ? m[0].toUpperCase() + "." : "";
  return [first, middle, last].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function emptyRoleBuckets(): Record<string, string[]> {
  return { sic: [], operator: [], drivers: [], responders: [] };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const apiUrl = Deno.env.get("SITREP_API_URL");
    const apiToken = Deno.env.get("SITREP_API_TOKEN");
    if (!apiUrl || !apiToken) {
      return json({ error: "SITREP backend not configured" }, 500);
    }

    const callerAuth = req.headers.get("Authorization") ?? "";
    const callerClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: callerAuth } },
    });

    const { data: { user: callerUser }, error: callerErr } = await callerClient.auth.getUser();
    if (callerErr || !callerUser) {
      return json({ error: "Not authenticated" }, 401);
    }

    const { data: account, error: acctErr } = await callerClient
      .from("accounts")
      .select("role, employees(status)")
      .eq("auth_user_id", callerUser.id)
      .maybeSingle();
    if (acctErr) throw acctErr;
    const role = (account && account.role) || "";
    if (role !== "admin" && role !== "operator") {
      return json({ error: "Not authorized" }, 403);
    }

    // A ban stops the next sign-in, but a token already in a browser stays
    // valid until it expires, so the role alone is not enough here.
    const callerEmpEmbed: any = account?.employees;
    const callerEmp = Array.isArray(callerEmpEmbed) ? callerEmpEmbed[0] : callerEmpEmbed;
    const callerStatus = callerEmp?.status;
    if (callerStatus === "Reassigned" || callerStatus === "Resigned" || callerStatus === "Terminated") {
      return json({ error: "This account is no longer active" }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const action = body.action || "sitreps";

    // Team-filtered dropdown rosters from the employees table. Uses the service
    // role key because operator callers cannot read other employees' rows under
    // RLS; only name/team/role fields leave this function (no contact PII).
    if (action === "roster") {
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceKey) return json({ error: "Service key not configured" }, 500);
      const adminClient = createClient(supabaseUrl, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: emps, error: empErr } = await adminClient
        .from("employees")
        .select("first_name, middle_name, last_name, status, team, sitrep_roles");
      if (empErr) throw empErr;

      const teams: Record<string, Record<string, string[]>> = {};
      TEAM_NAMES.forEach((t) => { teams[t] = emptyRoleBuckets(); });
      const all = emptyRoleBuckets();

      (emps || []).forEach((e) => {
        if (INACTIVE_STATUSES.has(String(e.status || ""))) return;
        const name = formatRosterName(e);
        if (!name) return;
        const roles = Array.isArray(e.sitrep_roles) ? e.sitrep_roles : [];
        const empTeam = String(e.team || "");
        const isAllTeams = empTeam === "All";
        roles.forEach((r) => {
          const bucket = DB_TO_ROSTER_ROLE[String(r)];
          if (!bucket || ROSTER_ROLE_KEYS.indexOf(bucket) === -1) return;
          all[bucket].push(name);
          if (isAllTeams) {
            TEAM_NAMES.forEach((t) => teams[t][bucket].push(name));
          } else if (TEAM_NAMES.indexOf(empTeam) !== -1) {
            teams[empTeam][bucket].push(name);
          }
        });
      });

      const sortClean = (list: string[]) =>
        [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));

      TEAM_NAMES.forEach((t) => {
        ROSTER_ROLE_KEYS.forEach((k) => { teams[t][k] = sortClean(teams[t][k]); });
      });
      ROSTER_ROLE_KEYS.forEach((k) => { all[k] = sortClean(all[k]); });

      return json({ ok: true, teams, all });
    }

    const tokenParam = "token=" + encodeURIComponent(apiToken);

    const forward = async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      const text = await res.text();
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch (_) {
        return json({ error: "Non-JSON response from backend" }, 502);
      }
      return json(data);
    };

    if (action === "submit") {
      const { action: _strip, ...payload } = body;
      return await forward(apiUrl + "?" + tokenParam, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }

    if (action === "photo") {
      const id = String(body.id || "").trim();
      if (!id) return json({ error: "id required" }, 400);
      return await forward(apiUrl + "?action=photo&id=" + encodeURIComponent(id) + "&" + tokenParam);
    }

    // Main sheet rows (the SITREP reports) plus the responder log (one row per
    // driver/responder per sitrep). The log lets the admin dashboards attribute
    // a sitrep to an employee even when the main sheet's name columns are
    // incomplete, and is fetched sequentially to avoid concurrent cold starts.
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
    return json({ error: (err && (err as Error).message) || "Sitrep data failed." }, 500);
  }
});