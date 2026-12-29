// Employee Dashboard (admin only). Per-employee activity + HR summary. SITREP
// attribution is roster-based: a call counts for an employee when their name
// matches Responders / Drivers / Operator in Charge / SIC / PCR By fields, or
// when they appear in the responder log for that sitrep (covers main-sheet rows
// whose name columns are incomplete).

let empDashboardLoaded = false;

const GENERATIONAL_SUFFIXES = new Set(["i", "ii", "iii", "iv", "v", "jr", "sr"]);

function normalizeName(s) {
    return String(s || "")
        .toLowerCase()
        .replace(/\./g, "")
        .replace(/,/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean)
        .filter(t => !GENERATIONAL_SUFFIXES.has(t))
        .join(" ");
}

function employeeNameVariants(emp) {
    const first = (emp && emp.first_name || "").trim();
    const last = (emp && emp.last_name || "").trim();
    const middle = (emp && emp.middle_name || "").trim();
    const variants = new Set();
    if (first && last) {
        variants.add(normalizeName(first + " " + last));
        if (middle) {
            variants.add(normalizeName(first + " " + middle + " " + last));
            const initial = middle[0];
            variants.add(normalizeName(first + " " + initial + ". " + last));
            variants.add(normalizeName(first + " " + initial + " " + last));
        }
    }
    return variants;
}

// Lenient fallback: matches when every significant first and last name token
// appears in the candidate, regardless of middle name / initial / generational
// suffix (Jr., Sr., II, etc.) / multi-word surname differences.
function nameTokensMatch(candidate, emp) {
    const first = normalizeName(emp && emp.first_name);
    const last = normalizeName(emp && emp.last_name);
    if (!first || !last) return false;
    const tokens = normalizeName(candidate).split(" ").filter(Boolean);
    const firstOk = first.split(" ").every(t => tokens.includes(t));
    const lastOk = last.split(" ").every(t => tokens.includes(t));
    return firstOk && lastOk;
}

async function loadEmployeeDashboard(force) {
    try {
        if (!employees.length) await reloadEmployees();
        if (force || !empDashboardLoaded) {
            await loadSitrepDashboard(force);
            empDashboardLoaded = true;
        }
        populateEmployeeSelect();
        renderEmployeeDashboard();
    } catch (err) {
        console.error("Failed to load employee dashboard:", err);
        const content = document.getElementById("empDashboardContent");
        if (content) content.classList.add("d-none");
        const empty = document.getElementById("empDashboardEmpty");
        if (empty) {
            empty.classList.remove("d-none");
            empty.innerHTML = empEmptyStateHtml(true, "Failed to load: " + (err.message || err));
        }
    }
}

function empEmptyStateHtml(isError, message) {
    if (isError) {
        return '<div class="emp-empty-card">' +
            '<div class="emp-empty-icon" style="background:#fef2f2;color:#dc2626;"><i class="fa-solid fa-triangle-exclamation"></i></div>' +
            '<h5 class="emp-empty-title">Couldn\'t load employee data</h5>' +
            '<p class="emp-error-text mb-0">' + esc(message || "Please try refreshing.") + '</p>' +
            '</div>';
    }
    return '<div class="emp-empty-card">' +
        '<div class="emp-empty-icon"><i class="fa-regular fa-user"></i></div>' +
        '<h5 class="emp-empty-title">Select an employee</h5>' +
        '<p class="emp-empty-text mb-0">Choose a team member above to see their SITREP activity, role involvement, response times, and approved leave.</p>' +
        '</div>';
}

function empDisplayName(e) {
    const parts = [e.first_name];
    if (e.middle_name) parts.push(e.middle_name[0] + ".");
    if (e.last_name) parts.push(e.last_name);
    return parts.join(" ") || "—";
}

function populateEmployeeSelect() {
    const sel = document.getElementById("empDashboardSelect");
    if (!sel) return;
    const prev = sel.value;
    const sorted = [...employees].sort((a, b) => empDisplayName(a).localeCompare(empDisplayName(b)));
    sel.innerHTML = '<option value="">-- Select Employee --</option>' +
        sorted.map(e => `<option value="${e.employeeId}">${esc(empDisplayName(e))}${e.position ? " — " + esc(e.position) : ""}</option>`).join("");
    if (prev) sel.value = prev;
}

function empRoleMatched(r, n, emp) {
    const m = { sic: false, operator: false, responder: false, driver: false, pcr: false };
    if (!n) return m;
    const variants = employeeNameVariants(emp);
    const isEmp = x => variants.has(normalizeName(x)) || nameTokensMatch(x, emp);
    if (isEmp(r["Shift-In-Charge (SIC)"])) m.sic = true;
    if (isEmp(r["Operator in Charge"])) m.operator = true;
    if (splitJoined(r["Responders"]).some(x => isEmp(x))) m.responder = true;
    if (splitJoined(r["Drivers"]).some(x => isEmp(x))) m.driver = true;
    if (splitJoined(r["PCR By"]).some(x => isEmp(x))) m.pcr = true;
    return m;
}

// Distinct sitrep numbers for which the employee appears in the responder log.
function employeeLogSitreps(emp) {
    const set = new Set();
    const variants = employeeNameVariants(emp);
    sitrepLog.forEach(r => {
        if (!r || !r.name) return;
        if (variants.has(normalizeName(r.name)) || nameTokensMatch(r.name, emp)) {
            set.add(String(r.sitrepNo || "").trim().toLowerCase());
        }
    });
    return set;
}

// Number of PCRs the employee prepared (counts each entry in "PCR By", even
// multiple within the same sitrep).
function empPcrCount(r, emp) {
    const variants = employeeNameVariants(emp);
    return splitJoined(r["PCR By"]).filter(x =>
        variants.has(normalizeName(x)) || nameTokensMatch(x, emp)
    ).length;
}

function renderEmployeeDashboard() {
    const sel = document.getElementById("empDashboardSelect");
    const content = document.getElementById("empDashboardContent");
    const empty = document.getElementById("empDashboardEmpty");
    if (!sel || !content || !empty) return;

    const emp = sel.value ? employees.find(e => e.employeeId === Number(sel.value)) : null;
    if (!emp) {
        content.classList.add("d-none");
        empty.classList.remove("d-none");
        empty.innerHTML = empEmptyStateHtml(false);
        return;
    }
    empty.classList.add("d-none");
    content.classList.remove("d-none");

    const name = empDisplayName(emp);
    const n = normName(name);
    const entry = rosterEntry(name);
    const logSitreps = employeeLogSitreps(emp);
    const matched = n ? sitrepRows.filter(r => {
        const m = empRoleMatched(r, n, emp);
        return m.sic || m.operator || m.responder || m.driver || m.pcr ||
            logSitreps.has(String(r["SITREP #"] || "").trim().toLowerCase());
    }) : [];

    renderEmpHeader(emp, entry);
    renderEmpStats(matched, emp, n);
    renderEmpCharts(matched, n, emp);
    renderEmpTimes(matched);
    loadEmpLeave(emp);
}

function empAvatarFallback(emp) {
    const parts = [String((emp && emp.first_name) || "").trim(), String((emp && emp.last_name) || "").trim()].filter(Boolean);
    const initials = (parts.length ? parts.map(p => p[0]).join("") : (String((emp && emp.employee_id) || "?")[0])).slice(0, 2).toUpperCase();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88" viewBox="0 0 88 88">' +
        '<rect width="88" height="88" rx="44" fill="#eaf2ff"/>' +
        '<text x="44" y="53" font-family="Inter, Segoe UI, sans-serif" font-size="30" font-weight="700" text-anchor="middle" fill="#2563eb">' + esc(initials) + '</text></svg>';
    return "data:image/svg+xml," + encodeURIComponent(svg);
}

function empTeamChipHtml(teamName) {
    const name = String(teamName || "").trim();
    const key = name.toLowerCase();
    const cls = key === "alpha" ? "team-c-alpha"
        : key === "bravo" ? "team-c-bravo"
        : key === "charlie" ? "team-c-charlie"
        : key === "all" ? "team-c-allteams"
        : "team-c-unassigned";
    const label = key === "all" ? "All Teams" : (name || "Unassigned");
    return '<span class="emp-chip-team ' + cls + '"><span class="emp-chip-dot"></span>' + esc(label) + '</span>';
}

function renderEmpChipGroup(el, items, chipFn) {
    if (!el) return;
    if (!items || !items.length) {
        el.innerHTML = '<span class="emp-dash-muted">—</span>';
        return;
    }
    el.innerHTML = items.map(chipFn).join('<span class="emp-pill-sep">, </span>');
}

function renderEmpHeader(emp, entry) {
    setText("empName", empDisplayName(emp));
    setText("empPosition", emp.position || "—");
    setText("empEmploymentType", emp.employment_type || "—");
    setText("empEligibility", emp.eligibility || "—");
    setText("empTenure", tenureText(emp.date_of_joining));

    const statusEl = document.getElementById("empStatusBadge");
    if (statusEl) {
        const statusClasses = {
            "Active": "emp-status-active",
            "On Leave": "emp-status-leave",
            "Reassigned": "emp-status-reassigned",
            "Resigned": "emp-status-resigned",
            "Terminated": "emp-status-terminated"
        };
        statusEl.className = "emp-status-badge " + (statusClasses[emp.status] || "emp-status-neutral");
        statusEl.innerText = emp.status || "—";
    }

    const codeEl = document.getElementById("empCodeChip");
    if (codeEl) {
        const code = String(emp.employee_id || "").trim();
        codeEl.innerText = code;
        codeEl.classList.toggle("d-none", !code);
    }

    const avatar = document.getElementById("empAvatar");
    if (avatar) {
        avatar.src = emp.profile_picture ? emp.profile_picture : empAvatarFallback(emp);
    }

    const dbTeam = String(emp.team || "").trim();
    const dbRoles = Array.isArray(emp.sitrep_roles) ? emp.sitrep_roles : [];
    const dbRoleLabels = { sic: "SIC", operator: "Operator", driver: "Driver", responder: "Responder" };
    const roleText = ["sic", "operator", "driver", "responder"]
        .filter(r => dbRoles.includes(r))
        .map(r => dbRoleLabels[r]);
    const note = document.getElementById("empRosterNote");
    const teamsEl = document.getElementById("empTeams");
    const rolesEl = document.getElementById("empRoles");

    if (dbTeam || roleText.length) {
        renderEmpChipGroup(teamsEl, [dbTeam || "Unassigned"], empTeamChipHtml);
        renderEmpChipGroup(rolesEl, roleText, label => '<span class="emp-chip-role">' + esc(label) + '</span>');
        if (note) note.classList.add("d-none");
    } else if (entry) {
        const fallbackTeams = entry.teams.size ? [...entry.teams].sort() : [];
        const fallbackRoles = entry.roles.size ? [...entry.roles] : [];
        renderEmpChipGroup(teamsEl, fallbackTeams, empTeamChipHtml);
        renderEmpChipGroup(rolesEl, fallbackRoles, label => '<span class="emp-chip-role">' + esc(label) + '</span>');
        if (note) note.classList.add("d-none");
    } else {
        renderEmpChipGroup(teamsEl, [], empTeamChipHtml);
        renderEmpChipGroup(rolesEl, [], label => label);
        if (note) {
            note.classList.remove("d-none");
            note.innerText = "Not in the active response roster — no SITREP activity is linked to this employee.";
        }
    }
}

function tenureText(dateStr) {
    if (!dateStr) return "—";
    const m = String(dateStr).match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return String(dateStr);
    const joined = new Date(+m[1], +m[2] - 1, +m[3]);
    const now = new Date();
    let years = now.getFullYear() - joined.getFullYear();
    let months = now.getMonth() - joined.getMonth();
    if (months < 0) { years--; months += 12; }
    if (years <= 0) return months + " mo";
    return years + " yr " + months + " mo";
}

function renderEmpStats(matched, emp, n) {
    const thisMonth = sitrepMonthKey();
    let sic = 0, operator = 0, pcr = 0, fatal = 0, month = 0;
    matched.forEach(r => {
        const m = empRoleMatched(r, n, emp);
        if (m.sic) sic++;
        if (m.operator) operator++;
        pcr += empPcrCount(r, emp);
        if (String(r["Call Date"] || "").startsWith(thisMonth)) month++;
        if (String(r["Victim Status"] || "").toLowerCase().includes("demised")) fatal++;
    });
    setText("empStatTotal", matched.length);
    setText("empStatSic", sic);
    setText("empStatOperator", operator);
    setText("empStatPcr", pcr);
    setText("empStatMonth", month);
    setText("empStatFatal", fatal);
}

function empChartOpts(indexAxis) {
    const opts = baseOpts();
    opts.scales.x.ticks = { ...(opts.scales.x.ticks || {}), color: "#64748b", font: { size: 10, family: "Inter, sans-serif" } };
    opts.scales.y.ticks = { ...(opts.scales.y.ticks || {}), color: "#64748b", font: { size: 10, family: "Inter, sans-serif" }, precision: 0 };
    opts.scales.x.grid = { color: "rgba(15, 23, 42, .06)" };
    opts.scales.y.grid = { color: "rgba(15, 23, 42, .06)" };
    if (indexAxis) opts.indexAxis = indexAxis;
    return opts;
}

function empTeamChartColor(teamName, i) {
    const k = String(teamName || "").toLowerCase();
    if (k === "alpha") return "#dc3545";
    if (k === "bravo") return "#0d6efd";
    if (k === "charlie") return "#198754";
    return CHART_COLORS[i % CHART_COLORS.length];
}

function renderEmpCharts(rows, n, emp) {
    const map = {};
    rows.forEach(r => {
        const k = String(r["Call Date"] || "").slice(0, 7);
        if (k) map[k] = (map[k] || 0) + 1;
    });
    const keys = Object.keys(map).sort();
    buildChart("empMonthlyChart", {
        type: "line",
        data: {
            labels: keys.map(k => {
                const p = k.split("-");
                return MONTH_LABELS[Number(p[1]) - 1] + " " + p[0];
            }),
            datasets: [{
                label: "SITREPs",
                data: keys.map(k => map[k]),
                borderColor: "#2563eb",
                backgroundColor: "rgba(37, 99, 235, .10)",
                fill: true,
                tension: 0.35,
                borderWidth: 2,
                pointRadius: 3,
                pointBackgroundColor: "#ffffff",
                pointBorderColor: "#2563eb",
                pointBorderWidth: 2,
                pointHoverRadius: 5
            }]
        },
        options: empChartOpts()
    });

    let sicCount = 0, opCount = 0, respCount = 0, drvCount = 0, pcrCount = 0;
    rows.forEach(r => {
        const m = empRoleMatched(r, n, emp);
        if (m.sic) sicCount++;
        if (m.operator) opCount++;
        if (m.responder) respCount++;
        if (m.driver) drvCount++;
        pcrCount += empPcrCount(r, emp);
    });
    const roles = [
        ["SIC", sicCount, "#2563eb"],
        ["Operator", opCount, "#14b8a6"],
        ["Responder", respCount, "#8b5cf6"],
        ["Driver", drvCount, "#f59e0b"],
        ["PCR", pcrCount, "#ec4899"]
    ].filter(x => x[1] > 0);
    buildChart("empRoleChart", {
        type: "bar",
        data: {
            labels: roles.map(r => r[0]),
            datasets: [{
                label: "Calls",
                data: roles.map(r => r[1]),
                backgroundColor: roles.map(r => r[2]),
                borderRadius: 6,
                borderSkipped: false,
                maxBarThickness: 24
            }]
        },
        options: empChartOpts("y")
    });

    const teamCounts = {};
    rows.forEach(r => teamNames(r["Assigned Team"]).forEach(t => teamCounts[t] = (teamCounts[t] || 0) + 1));
    const teams = Object.entries(teamCounts).sort((a, b) => b[1] - a[1]);
    buildChart("empTeamChart", {
        type: "bar",
        data: {
            labels: teams.map(e => e[0]),
            datasets: [{
                label: "Calls",
                data: teams.map(e => e[1]),
                backgroundColor: teams.map((e, i) => empTeamChartColor(e[0], i)),
                borderRadius: 6,
                borderSkipped: false,
                maxBarThickness: 52
            }]
        },
        options: empChartOpts()
    });
}

function renderEmpTimes(rows) {
    setText("empTimeDa", fmtMinutes(avgMinutes(rows.map(r => minutesBetween(r["Dispatched Time"], r["Arrival at Scene"])))));
    setText("empTimeSh", fmtMinutes(avgMinutes(rows.map(r => minutesBetween(r["Take Off from Scene"], r["Arrival at Hospital"])))));
}

async function loadEmpLeave(emp) {
    const tile = document.getElementById("empLeaveTile");
    if (tile) tile.innerText = "…";
    try {
        const { data, error } = await supabaseClient
            .from("leave_requests")
            .select("start_date,end_date,leave_type,status")
            .eq("employee_id", emp.employeeId)
            .eq("status", "Approved");
        if (error) throw error;
        const reqs = data || [];
        let days = 0;
        reqs.forEach(l => {
            const sm = String(l.start_date || "").match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
            const em = String(l.end_date || "").match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
            if (sm && em) {
                const s = new Date(+sm[1], +sm[2] - 1, +sm[3]);
                const e = new Date(+em[1], +em[2] - 1, +em[3]);
                days += Math.max(1, Math.round((e - s) / 86400000) + 1);
            }
        });
        setText("empLeaveTile", reqs.length + " approved (" + days + " days)");
    } catch (err) {
        setText("empLeaveTile", "—");
        console.error("Failed to load leave:", err);
    }
}

document.addEventListener("DOMContentLoaded", function () {
    const sel = document.getElementById("empDashboardSelect");
    if (sel) sel.addEventListener("change", renderEmployeeDashboard);
});