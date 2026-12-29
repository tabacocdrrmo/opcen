let employees = [];
let filteredEmployees = [];
let targetEmployeeId = null;
let currentViewEmployee = null;
let currentViewEmergency = {};
let currentPage = 1;
const pageSize = 10;

const selectedEmployeeIds = new Set();
let activeTeamFilter = "";
let teamAssignMode = "single";
let teamAssignTargetIds = [];
let teamAssignSaving = false;
let sitrepRolesTouched = false;
const SITREP_ROLE_ORDER = ["sic", "operator", "driver", "responder"];
const SITREP_ROLE_LABELS = { sic: "SIC", operator: "Operator", driver: "Driver", responder: "Responder" };

function markSitrepRolesTouched() {
    sitrepRolesTouched = true;
}

function sitrepRoleLabels(roles) {
    const arr = Array.isArray(roles) ? roles : [];
    return SITREP_ROLE_ORDER.filter(r => arr.includes(r)).map(r => SITREP_ROLE_LABELS[r]);
}

function teamColorClass(team) {
    return team === "Alpha" ? "team-c-alpha"
        : team === "Bravo" ? "team-c-bravo"
        : team === "Charlie" ? "team-c-charlie"
        : team === "All" ? "team-c-allteams"
        : "team-c-unassigned";
}

function teamDisplayLabel(team) {
    return team === "All" ? "All Teams" : (team || "Unassigned");
}

function teamBadgeHtml(team, empId) {
    const label = teamDisplayLabel(team);
    return `<button type="button" class="team-pill ${teamColorClass(team)}" onclick="openSingleTeamModal(${empId})" title="Change team &amp; SITREP roles"><span class="team-dot"></span>${escapeHtml(label)}</button>`;
}

function setEmpTeamChoice(team) {
    const v = team || "";
    document.querySelectorAll('input[name="empTeamChoice"]').forEach(r => { r.checked = r.value === v; });
}

// Every browser -> accounts call goes through this. Supabase's client throws a
// bare "non-2xx status code" for edge-function errors, so pull the real message
// out of the response body or the real cause is invisible to the user.
async function accountAdmin(action, payload = {}) {
    const { data, error } = await supabaseClient.functions.invoke("account-admin", {
        body: { action, ...payload }
    });
    if (error) {
        let detail = error.message || String(error);
        try {
            if (error.context && typeof error.context.json === "function") {
                const body = await error.context.json();
                if (body && body.error) detail = body.error;
            }
        } catch (_) { /* keep the generic message */ }
        throw new Error(detail);
    }
    if (!data || data.ok !== true) throw new Error((data && data.error) || "Account request failed.");
    return data;
}

function getSession() {
    const raw = sessionStorage.getItem("crewSession");
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function clearSession() {
    sessionStorage.removeItem("crewSession");
}

function handleLogout() {
    supabaseClient.auth.signOut();
    clearSession();
    window.location.href = "index.html";
}

/**
 * sessionStorage is writable by whoever holds the browser, so the role stored
 * there proves nothing. Re-read the account and its employee status before
 * loading any data: a Reassigned, Resigned or Terminated admin must lose the
 * panel even when their tab still holds an old session.
 */
async function checkAdminAccess() {
    try {
        const { data: authData } = await supabaseClient.auth.getUser();
        const uid = authData && authData.user && authData.user.id;
        if (!uid) return { ok: false, blocked: false };

        const { data: account, error } = await supabaseClient
            .from("accounts")
            .select("role, employees(status)")
            .eq("auth_user_id", uid)
            .maybeSingle();
        // A failed lookup (offline, token mid-refresh) is not evidence of a
        // terminated account. Let the page load and let the server-side checks
        // on every data call refuse if the account really is blocked.
        if (error) {
            console.error("Access check lookup failed:", error);
            return { ok: true, blocked: false };
        }
        if (!account) return { ok: false, blocked: false };

        const status = account.employees && account.employees.status;
        const blocked = isBlockedStatus(status);
        return { ok: account.role === "admin" && !blocked, blocked: blocked };
    } catch (err) {
        console.error("Access check failed:", err);
        return { ok: true, blocked: false };
    }
}

document.addEventListener("DOMContentLoaded", async function () {
    const session = getSession();
    if (!session || session.role !== "admin") {
        window.location.href = "index.html";
        return;
    }

    const access = await checkAdminAccess();
    if (!access.ok) {
        clearSession();
        supabaseClient.auth.signOut();
        window.location.href = access.blocked ? "index.html?deactivated=1" : "index.html";
        return;
    }

    document.getElementById("adminUserDisplay").innerText = session.username;

    try {
        await reloadEmployees();
        await restoreExpiredLeaves();
    } catch (err) {
        console.error("Load error:", err);
        document.getElementById("tableBody").innerHTML =
            '<tr><td colspan="9" class="text-center text-danger py-4">Failed to load employees: ' + err.message + '</td></tr>';
    }
});

function getFilteredData() {
    const q = (document.getElementById("searchInput")?.value || "").toLowerCase().trim();
    const teamFilter = activeTeamFilter || "";
    return employees.filter(e => {
        if (teamFilter && (e.team || "Unassigned") !== teamFilter) return false;
        if (!q) return true;
        return [e.first_name, e.middle_name, e.last_name].filter(Boolean).join(" ").toLowerCase().includes(q) ||
            String(e.employee_id || "").toLowerCase().includes(q) ||
            (e.position || "").toLowerCase().includes(q) ||
            (e.employment_type || "").toLowerCase().includes(q);
    });
}

function refreshTable() {
    currentPage = 1;
    filteredEmployees = getFilteredData();
    renderTable();
    renderPagination();
}

function tableName(emp) {
    const parts = [emp.first_name];
    if (emp.middle_name) parts.push(emp.middle_name[0] + ".");
    if (emp.last_name) parts.push(emp.last_name);
    return parts.join(" ") || "—";
}

function renderTable() {
    renderTeamFilterPills();
    const tbody = document.getElementById("tableBody");
    const start = (currentPage - 1) * pageSize;
    const page = filteredEmployees.slice(start, start + pageSize);

    if (page.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">No employees found.</td></tr>';
        syncSelectAllCheckbox();
        updateTeamBulkBar();
        return;
    }

    tbody.innerHTML = page.map(emp => {
        const name = tableName(emp);
        const statusBadge = statusBadgeHtml(emp.status);
        const teamBadge = teamBadgeHtml(emp.team, emp.employeeId);
        const checked = selectedEmployeeIds.has(emp.employeeId) ? "checked" : "";
        const roleTag = emp.role === "admin"
            ? '<span class="role-tag role-tag-admin">Admin</span>'
            : emp.role === "operator"
                ? '<span class="role-tag role-tag-operator">Operator</span>'
                : '<span class="role-tag role-tag-staff">Staff</span>';

        return `<tr>
            <td data-label="Select" class="text-center"><input type="checkbox" class="form-check-input emp-row-check" ${checked} onchange="toggleEmployeeSelected(${emp.employeeId}, this.checked)" aria-label="Select ${escapeHtml(name)}"></td>
            <td data-label="Name" class="fw-medium">${escapeHtml(name)}</td>
            <td data-label="Employee ID"><span class="emp-id-chip">${escapeHtml(emp.employee_id)}</span></td>
            <td data-label="Team">${teamBadge}</td>
            <td data-label="Position" class="d-none d-md-table-cell">${escapeHtml(emp.position)}</td>
            <td data-label="Emp. Type" class="d-none d-lg-table-cell">${escapeHtml(emp.employment_type)}</td>
            <td data-label="Status">${statusBadge}</td>
            <td data-label="Role" class="d-none d-sm-table-cell">${roleTag}</td>
            <td data-label="Actions" class="text-end">
                <div class="d-flex gap-1 justify-content-end emp-actions">
                    <button class="btn btn-sm py-0 emp-act-btn emp-act-status" onclick="openStatusModal(${emp.employeeId}, '${escapeHtml(name)}', '${emp.status}')" title="Change Status" aria-label="Change Status">
                        <i class="fa-solid fa-flag"></i>
                    </button>
                    <button class="btn btn-sm py-0 emp-act-btn emp-act-view" onclick="openViewModal(${emp.employeeId})" title="View Details" aria-label="View Details">
                        <i class="fa-solid fa-eye"></i>
                    </button>
                    <button class="btn btn-sm py-0 emp-act-btn emp-act-edit" onclick="openEditEmployeeModal(${emp.employeeId})" title="Edit Details" aria-label="Edit Details">
                        <i class="fa-solid fa-pen"></i>
                    </button>
                    <button class="btn btn-sm py-0 emp-act-btn emp-act-delete" onclick="deleteEmployee(${emp.employeeId})" title="Delete" aria-label="Delete">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </div>
            </td>
        </tr>`;
    }).join("");

    syncSelectAllCheckbox();
    updateTeamBulkBar();
}

function currentPageEmployeeIds() {
    const start = (currentPage - 1) * pageSize;
    return filteredEmployees.slice(start, start + pageSize).map(e => e.employeeId);
}

function toggleEmployeeSelected(empId, checked) {
    if (checked) selectedEmployeeIds.add(empId);
    else selectedEmployeeIds.delete(empId);
    syncSelectAllCheckbox();
    updateTeamBulkBar();
}

function toggleSelectAllPage(checked) {
    currentPageEmployeeIds().forEach(id => {
        if (checked) selectedEmployeeIds.add(id);
        else selectedEmployeeIds.delete(id);
    });
    document.querySelectorAll(".emp-row-check").forEach(cb => { cb.checked = checked; });
    syncSelectAllCheckbox();
    updateTeamBulkBar();
}

function clearEmployeeSelection() {
    selectedEmployeeIds.clear();
    document.querySelectorAll(".emp-row-check").forEach(cb => { cb.checked = false; });
    syncSelectAllCheckbox();
    updateTeamBulkBar();
}

function syncSelectAllCheckbox() {
    const head = document.getElementById("selectAllEmployees");
    if (!head) return;
    const ids = currentPageEmployeeIds();
    const selectedOnPage = ids.filter(id => selectedEmployeeIds.has(id)).length;
    head.checked = ids.length > 0 && selectedOnPage === ids.length;
    head.indeterminate = selectedOnPage > 0 && selectedOnPage < ids.length;
}

function renderTeamFilterPills() {
    const wrap = document.getElementById("teamFilterPills");
    const counts = { all: employees.length, Alpha: 0, Bravo: 0, Charlie: 0, All: 0, Unassigned: 0 };
    employees.forEach(e => {
        const t = e.team || "Unassigned";
        if (Object.prototype.hasOwnProperty.call(counts, t) && t !== "all") counts[t]++;
    });

    if (wrap) {
        const defs = [
            { key: "", label: "All", cls: "team-c-all", count: counts.all },
            { key: "Alpha", label: "Alpha", cls: "team-c-alpha", count: counts.Alpha },
            { key: "Bravo", label: "Bravo", cls: "team-c-bravo", count: counts.Bravo },
            { key: "Charlie", label: "Charlie", cls: "team-c-charlie", count: counts.Charlie },
            { key: "All", label: "All Teams", cls: "team-c-allteams", count: counts.All },
            { key: "Unassigned", label: "Unassigned", cls: "team-c-unassigned", count: counts.Unassigned }
        ];
        wrap.innerHTML = defs.map(d =>
            `<button type="button" class="tf-pill ${d.cls}${activeTeamFilter === d.key ? " active" : ""}" data-team-key="${d.key}" aria-pressed="${activeTeamFilter === d.key}" onclick="setTeamFilter('${d.key}')">` +
            `<span class="tf-dot"></span><span>${d.label}</span><span class="tf-count">${d.count}</span></button>`
        ).join("");
    }

    document.querySelectorAll("[data-team-count]").forEach(el => {
        const k = el.getAttribute("data-team-count");
        if (Object.prototype.hasOwnProperty.call(counts, k) && k !== "all") {
            const n = counts[k];
            el.textContent = `${n} member${n === 1 ? "" : "s"}`;
        }
    });
}

function setTeamFilter(team) {
    activeTeamFilter = team || "";
    filterTable();
}

function updateTeamBulkBar() {
    const n = selectedEmployeeIds.size;
    const bar = document.getElementById("teamBulkBar");
    if (bar) {
        bar.classList.toggle("d-none", n === 0);
        bar.classList.toggle("d-flex", n > 0);
    }
    const countEl = document.getElementById("teamSelectedCount");
    if (countEl) countEl.innerText = `${n} selected`;
    const scopeEl = document.getElementById("bulkSelectionScope");
    if (scopeEl) {
        const pageIds = new Set(currentPageEmployeeIds());
        const offPage = [...selectedEmployeeIds].filter(id => !pageIds.has(id)).length;
        scopeEl.textContent = offPage > 0 ? `(${offPage} on other pages or filters)` : "";
    }
}

function setTeamAssignChoice(team) {
    const v = team || "";
    document.querySelectorAll('input[name="teamAssignChoice"]').forEach(r => { r.checked = r.value === v; });
}

function setTeamAssignRoleBoxes(roles) {
    const arr = Array.isArray(roles) ? roles : [];
    document.querySelectorAll('input[name="teamAssignRole"]').forEach(cb => { cb.checked = arr.includes(cb.value); });
}

function syncTeamAssignRoleState() {
    const isBulk = teamAssignMode === "bulk";
    const keepWrap = document.getElementById("bulkKeepRolesWrap");
    if (keepWrap) keepWrap.classList.toggle("d-none", !isBulk);
    const keepRoles = isBulk && document.getElementById("bulkKeepRolesCheck").checked;
    document.querySelectorAll('input[name="teamAssignRole"]').forEach(cb => { cb.disabled = keepRoles; });
    const hint = document.getElementById("teamAssignRolesHint");
    if (hint) {
        hint.textContent = isBulk
            ? (keepRoles
                ? "Only teams will change. Each person's existing SITREP roles stay untouched."
                : "Replaces every selected employee's SITREP roles with the pills ticked above (tick none to clear all roles).")
            : "Controls which SITREP dropdowns they appear in for their team (PCR By follows Responders). All Teams = all 3 teams.";
    }
}

function showTeamAssignModal() {
    const el = document.getElementById("teamAssignModal");
    const modal = bootstrap.Modal.getOrCreateInstance(el);
    // Bootstrap ignores .show() while the modal is mid-fade (e.g. right after a save).
    if (modal._isTransitioning) {
        el.addEventListener("hidden.bs.modal", () => modal.show(), { once: true });
    } else {
        modal.show();
    }
}

function openSingleTeamModal(empId) {
    const emp = employees.find(e => e.employeeId === empId);
    if (!emp) return alert("Employee not found.");

    teamAssignMode = "single";
    teamAssignTargetIds = [empId];

    document.getElementById("teamAssignTitle").innerText = "Assign Team & Roles";
    document.getElementById("teamAssignSubtitle").textContent =
        `${tableName(emp)}${emp.employee_id ? " (" + emp.employee_id + ")" : ""}${emp.position ? " · " + emp.position : ""}`;

    const preview = document.getElementById("teamAssignPeoplePreview");
    preview.classList.add("d-none");
    preview.innerHTML = "";

    setTeamAssignChoice(emp.team || "");
    setTeamAssignRoleBoxes(emp.sitrep_roles);
    document.getElementById("bulkKeepRolesCheck").checked = true;
    syncTeamAssignRoleState();
    renderTeamFilterPills();

    showTeamAssignModal();
}

function openBulkTeamModal() {
    const ids = [...selectedEmployeeIds];
    if (!ids.length) return;
    const selected = ids.map(id => employees.find(e => e.employeeId === id)).filter(Boolean);
    if (!selected.length) return;

    teamAssignMode = "bulk";
    teamAssignTargetIds = selected.map(e => e.employeeId);

    document.getElementById("teamAssignTitle").innerText =
        `Assign Team — ${selected.length} employee${selected.length === 1 ? "" : "s"}`;
    const teamsInSelection = [...new Set(selected.map(e => e.team || ""))];
    document.getElementById("teamAssignSubtitle").textContent = teamsInSelection.length === 1
        ? `All currently ${teamDisplayLabel(teamsInSelection[0])} — choose a team below.`
        : "Selected employees are on mixed teams — choose one team to apply to everyone.";

    const preview = document.getElementById("teamAssignPeoplePreview");
    preview.classList.remove("d-none");
    const shown = selected.slice(0, 10).map(e => `<span class="ta-preview-chip">${escapeHtml(tableName(e))}</span>`).join("");
    const more = selected.length > 10 ? `<span class="small text-muted ms-1">+${selected.length - 10} more</span>` : "";
    preview.innerHTML = shown + more;

    if (teamsInSelection.length === 1) {
        setTeamAssignChoice(teamsInSelection[0]);
    } else {
        // Mixed teams: leave nothing pre-selected so nobody accidentally saves Unassigned.
        document.querySelectorAll('input[name="teamAssignChoice"]').forEach(r => { r.checked = false; });
    }
    setTeamAssignRoleBoxes([]);
    document.getElementById("bulkKeepRolesCheck").checked = true;
    syncTeamAssignRoleState();
    renderTeamFilterPills();

    showTeamAssignModal();
}

async function saveTeamAssignment() {
    if (teamAssignSaving) return;
    const teamRadio = document.querySelector('input[name="teamAssignChoice"]:checked');
    if (!teamRadio) return alert("Please choose a team.");

    const team = teamRadio.value || null;
    const label = teamDisplayLabel(team);
    const ids = [...teamAssignTargetIds];
    if (!ids.length) return;

    const isBulk = teamAssignMode === "bulk";
    const empName = !isBulk && employees.find(e => e.employeeId === ids[0])
        ? tableName(employees.find(e => e.employeeId === ids[0]))
        : "";
    const applyRoles = !isBulk || !document.getElementById("bulkKeepRolesCheck").checked;
    const payload = { team };
    const roles = applyRoles
        ? SITREP_ROLE_ORDER.filter(r =>
            Array.from(document.querySelectorAll('input[name="teamAssignRole"]:checked')).some(cb => cb.value === r))
        : [];
    if (applyRoles) payload.sitrep_roles = roles;

    teamAssignSaving = true;
    const btn = document.getElementById("teamAssignSaveBtn");
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…';
    }

    try {
        const updatedIds = [];
        for (let i = 0; i < ids.length; i += 50) {
            const chunk = ids.slice(i, i + 50);
            // .select() surfaces silent RLS blocks as 0 returned rows.
            const { data, error } = await supabaseClient
                .from("employees")
                .update(payload)
                .in("id", chunk)
                .select("id");
            if (error) throw error;
            (data || []).forEach(r => updatedIds.push(r.id));
        }
        if (updatedIds.length !== ids.length) {
            throw new Error(`Only ${updatedIds.length} of ${ids.length} row(s) were updated — the rest were blocked.`);
        }

        const updatedSet = new Set(updatedIds);
        employees.forEach(e => {
            if (!updatedSet.has(e.employeeId)) return;
            e.team = team || "";
            if (applyRoles) e.sitrep_roles = roles.slice();
        });

        bootstrap.Modal.getOrCreateInstance(document.getElementById("teamAssignModal")).hide();
        if (isBulk) clearEmployeeSelection();

        filteredEmployees = getFilteredData();
        const totalPages = Math.max(1, Math.ceil(filteredEmployees.length / pageSize));
        if (currentPage > totalPages) currentPage = totalPages;
        renderTable();
        renderPagination();

        if (isBulk) {
            alert(`${updatedIds.length} employee(s) assigned to ${label}${applyRoles ? " and SITREP roles updated" : ""}.`);
        } else {
            alert(`${empName} assigned to ${label}${applyRoles ? " with SITREP roles updated" : ""}.`);
        }
    } catch (err) {
        alert((isBulk ? "Bulk team assignment failed: " : "Team assignment failed: ") + err.message);
    } finally {
        teamAssignSaving = false;
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fa-solid fa-check me-1"></i>Save Assignment';
        }
    }
}

function renderPagination() {
    const totalPages = Math.ceil(filteredEmployees.length / pageSize);
    let el = document.getElementById("pagination");
    if (!el) return;

    if (totalPages <= 1) {
        el.innerHTML = "";
        return;
    }

    let html = '<nav><ul class="pagination pagination-sm justify-content-center mb-0 mt-0">';

    html += `<li class="page-item ${currentPage === 1 ? 'disabled' : ''}">
        <a class="page-link" href="#" onclick="goToPage(${currentPage - 1}); return false;">«</a></li>`;

    for (let i = 1; i <= totalPages; i++) {
        html += `<li class="page-item ${i === currentPage ? 'active' : ''}">
            <a class="page-link" href="#" onclick="goToPage(${i}); return false;">${i}</a></li>`;
    }

    html += `<li class="page-item ${currentPage === totalPages ? 'disabled' : ''}">
        <a class="page-link" href="#" onclick="goToPage(${currentPage + 1}); return false;">»</a></li>`;

    html += '</ul></nav>';
    el.innerHTML = html;
}

function goToPage(n) {
    const totalPages = Math.ceil(filteredEmployees.length / pageSize);
    if (n < 1 || n > totalPages) return;
    currentPage = n;
    renderTable();
    renderPagination();
}

function statusBadgeHtml(status) {
    const s = String(status || "");
    const cls = s === "Active" ? "status-pill-active"
        : s === "On Leave" ? "status-pill-leave"
        : s === "Reassigned" ? "status-pill-reassigned"
        : s === "Resigned" ? "status-pill-resigned"
        : s === "Terminated" ? "status-pill-terminated"
        : "status-pill-neutral";
    return `<span class="status-pill ${cls}">${escapeHtml(s)}</span>`;
}

function updateStats(data) {
    document.getElementById("statTotal").innerText = data.length;
    document.getElementById("statActive").innerText = data.filter(e => e.status === "Active").length;
    document.getElementById("statOnLeave").innerText = data.filter(e => e.status === "On Leave").length;
    document.getElementById("statReassigned").innerText = data.filter(e => e.status === "Reassigned").length;
    document.getElementById("statResigned").innerText = data.filter(e => e.status === "Resigned").length;
    document.getElementById("statTerminated").innerText = data.filter(e => e.status === "Terminated").length;
}

function filterTable() {
    currentPage = 1;
    filteredEmployees = getFilteredData();
    renderTable();
    renderPagination();
}

function openStatusModal(empId, name, currentStatus) {
    targetEmployeeId = empId;
    document.getElementById("statusEmployeeName").innerText = name;
    document.getElementById("statusSelect").value = currentStatus;
    new bootstrap.Modal(document.getElementById("statusModal")).show();
}

async function confirmStatusChange() {
    const newStatus = document.getElementById("statusSelect").value;
    if (!targetEmployeeId) return;

    try {
        // .select() matters: an update blocked by RLS returns no error and no
        // rows, so without it a refused write would still look like a success.
        const { data: updated, error: statusErr } = await supabaseClient
            .from("employees")
            .update({ status: newStatus })
            .eq("id", targetEmployeeId)
            .select("id");
        if (statusErr) throw statusErr;
        if (!updated || updated.length === 0) {
            throw new Error("The status was not saved — the update was blocked.");
        }
        const emp = employees.find(e => e.employeeId === targetEmployeeId);
        if (emp) emp.status = newStatus;
        refreshTable();
        updateStats(employees);
        bootstrap.Modal.getInstance(document.getElementById("statusModal")).hide();
    } catch (err) {
        alert("Error updating status: " + err.message);
        return;
    }

    // Resigned and Terminated also lose their login. The status is already
    // saved, so a failure here is reported rather than rolled back: the roster
    // has to stay truthful, and the admin needs to know the login is still open.
    try {
        await accountAdmin("set-status", { employeeId: targetEmployeeId, status: newStatus });
    } catch (err) {
        alert(
            "The status was saved, but the login could not be updated: " + err.message +
            "\n\nSet the status again to retry, or disable the login in Supabase."
        );
    }
}

let editingEmployeeId = null;
let pendingEmpImage = null;

function usernameToEmail(username) {
    return username
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .toLowerCase() + '@placeholder.com';
}

function togglePasswordInput(inputId, btn) {
    const input = document.getElementById(inputId);
    if (input.type === "password") {
        input.type = "text";
    } else {
        input.type = "password";
    }
}

async function resetAccountPassword() {
    const username = document.getElementById("resetUsername").value.trim();
    const password = document.getElementById("resetPassword").value;
    if (!username) return alert("Please enter the username.");
    if (!password) return alert("Please enter a new password.");
    if (password.length < 6) return alert("Password must be at least 6 characters.");
    if (!confirm(`Reset the password for "${username}"? The employee will need the new password to log in.`)) return;

    const btn = document.getElementById("resetAccountBtn");
    if (btn) btn.disabled = true;
    try {
        const { data, error } = await supabaseClient.functions.invoke("reset-password", {
            body: { username, password }
        });
        if (error) throw error;
        if (!data?.ok) throw new Error(data?.error || "Reset failed.");
        alert(`Password reset for "${username}". Share the new password with them.`);
        document.getElementById("resetPassword").value = "";
    } catch (err) {
        alert("Error resetting password: " + (err.message || err));
    } finally {
        if (btn) btn.disabled = false;
    }
}

function toggleEmpPassword() {
    const input = document.getElementById("empPassword");
    if (input.type === "password") {
        input.type = "text";
    } else {
        input.type = "password";
    }
}

function previewEmpImage(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (!String(file.type || "").startsWith("image/")) {
        pendingEmpImage = null;
        return alert("Please select an image file.");
    }
    pendingEmpImage = file;
    const img = document.getElementById("empPicPreview");
    if (img) img.src = URL.createObjectURL(file);
}

async function uploadEmpImage(file, namePrefix) {
    const { blob, error } = await prepareProfileImage(file);
    if (error) throw new Error(error);
    const safePrefix = String(namePrefix).replace(/[^\w-]/g, "_");
    const fileName = `${safePrefix}_${Date.now()}.jpg`;
    const { error: uploadErr } = await supabaseClient.storage
        .from('profile-pictures')
        .upload(fileName, blob, { upsert: true, contentType: "image/jpeg" });
    if (uploadErr) throw new Error(`Upload failed: ${uploadErr.message}`);
    const { data: urlData } = supabaseClient.storage
        .from('profile-pictures')
        .getPublicUrl(fileName);
    return urlData.publicUrl;
}

function toggleEmpEduExtra() {
    const val = document.getElementById("empEducAttain").value;
    const showInst = val === "High School Graduate" || val === "College Graduate" || val === "Master's Degree" || val === "Doctoral Degree";
    const showCourse = val === "College Graduate" || val === "Master's Degree" || val === "Doctoral Degree";
    document.querySelectorAll(".edu-extra-institution").forEach(el => el.style.display = showInst ? "block" : "none");
    document.querySelectorAll(".edu-extra-course").forEach(el => el.style.display = showCourse ? "block" : "none");
}

document.getElementById("empEducAttain").addEventListener("change", toggleEmpEduExtra);

function resetEmployeeForm() {
    editingEmployeeId = null;
    pendingEmpImage = null;
    sitrepRolesTouched = false;
    document.getElementById("empPicPreview").src = "assets/images/img_placeholder.jpg";
    ["empUsername","empPassword","empFirstName","empMiddleName","empLastName","empDob","empAddress","empContact","empEmail",
     "empEmployeeId","empPositionInput","empEligibilityInput","empDateOfJoining","empEducInstitution","empEducCourse",
     "empContactPerson","empEmergencyRel","empEmergencyNo"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
    });
    ["empRole","empGender","empMarital","empBloodtype","empEmpType","empStatus","empEducAttain"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
    });
    document.getElementById("empStatus").value = "Active";
    setEmpTeamChoice("");
    document.querySelectorAll('input[name="empSitrepRole"]').forEach(cb => { cb.checked = false; });
    toggleEmpEduExtra();
}

// Pre-fill SITREP role checkboxes from the position text for a new employee.
// Stops guessing once the admin ticks a role manually or when editing someone
// who already has saved roles.
function suggestSitrepRolesFromPosition() {
    if (editingEmployeeId || sitrepRolesTouched) return;
    const pos = (document.getElementById("empPositionInput").value || "").toLowerCase();
    const suggested = [];
    if (/\bsic\b|shift[\s-]*in[\s-]*charge/.test(pos)) suggested.push("sic");
    if (/operator|dispatch|radio/.test(pos)) suggested.push("operator");
    if (/driver/.test(pos)) suggested.push("driver");
    if (/responder|paramedic|\bemt\b|medic/.test(pos)) suggested.push("responder");
    document.querySelectorAll('input[name="empSitrepRole"]').forEach(cb => {
        cb.checked = suggested.includes(cb.value);
    });
}

function setSitrepRoleCheckboxes(roles) {
    const arr = Array.isArray(roles) ? roles : [];
    document.querySelectorAll('input[name="empSitrepRole"]').forEach(cb => {
        cb.checked = arr.includes(cb.value);
    });
}

function openAddEmployeeModal() {
    resetEmployeeForm();
    document.getElementById("employeeFormTitle").innerText = "Add Employee";
    document.getElementById("empPasswordWrap").style.display = "";
    new bootstrap.Modal(document.getElementById("employeeFormModal")).show();
}

async function openEditEmployeeModal(empId) {
    const emp = employees.find(e => e.employeeId === empId);
    if (!emp) return alert("Employee not found.");

    resetEmployeeForm();
    editingEmployeeId = empId;

    document.getElementById("employeeFormTitle").innerText = "Edit Employee";
    document.getElementById("empPasswordWrap").style.display = "none";

    document.getElementById("empUsername").value = emp.username || "";
    document.getElementById("empRole").value = emp.role || "staff";
    document.getElementById("empFirstName").value = emp.first_name || "";
    document.getElementById("empMiddleName").value = emp.middle_name || "";
    document.getElementById("empLastName").value = emp.last_name || "";
    document.getElementById("empGender").value = emp.gender || "";
    document.getElementById("empDob").value = emp.date_of_birth || "";
    document.getElementById("empMarital").value = emp.marital_status || "";
    document.getElementById("empAddress").value = emp.address || "";
    document.getElementById("empContact").value = emp.contact_number || "";
    document.getElementById("empEmail").value = emp.email || "";
    document.getElementById("empBloodtype").value = emp.blood_type || "";
    document.getElementById("empEmployeeId").value = emp.employee_id || "";
    document.getElementById("empPositionInput").value = emp.position || "";
    setEmpTeamChoice(emp.team || "");
    setSitrepRoleCheckboxes(emp.sitrep_roles);
    sitrepRolesTouched = true;
    document.getElementById("empEmpType").value = emp.employment_type || "";
    document.getElementById("empEligibilityInput").value = emp.eligibility || "";
    document.getElementById("empDateOfJoining").value = emp.date_of_joining || "";
    document.getElementById("empStatus").value = emp.status || "Active";
    document.getElementById("empEducAttain").value = emp.educational_attainment || "";
    document.getElementById("empEducInstitution").value = emp.educational_institution || "";
    document.getElementById("empEducCourse").value = emp.educational_course || "";
    document.getElementById("empPicPreview").src = emp.profile_picture || "assets/images/img_placeholder.jpg";
    toggleEmpEduExtra();

    try {
        const { data: contacts } = await supabaseClient
            .from("emergency_contacts")
            .select("*")
            .eq("employee_id", empId);
        const ec = contacts && contacts.length > 0 ? contacts[0] : {};
        document.getElementById("empContactPerson").value = ec.contact_person || "";
        document.getElementById("empEmergencyRel").value = ec.relationship || "";
        document.getElementById("empEmergencyNo").value = ec.contact_number || "";
    } catch (err) {
        console.error("Error loading emergency contact:", err);
    }

    new bootstrap.Modal(document.getElementById("employeeFormModal")).show();
}

function collectEmployeeForm() {
    return {
        employee_id: document.getElementById("empEmployeeId").value.trim(),
        first_name: document.getElementById("empFirstName").value.trim(),
        middle_name: document.getElementById("empMiddleName").value.trim(),
        last_name: document.getElementById("empLastName").value.trim(),
        gender: document.getElementById("empGender").value,
        date_of_birth: document.getElementById("empDob").value || null,
        marital_status: document.getElementById("empMarital").value,
        blood_type: document.getElementById("empBloodtype").value || null,
        address: document.getElementById("empAddress").value.trim(),
        contact_number: document.getElementById("empContact").value.trim(),
        email: document.getElementById("empEmail").value.trim(),
        position: document.getElementById("empPositionInput").value.trim(),
        team: (document.querySelector('input[name="empTeamChoice"]:checked')?.value) || null,
        sitrep_roles: Array.from(document.querySelectorAll('input[name="empSitrepRole"]:checked')).map(cb => cb.value),
        employment_type: document.getElementById("empEmpType").value,
        eligibility: document.getElementById("empEligibilityInput").value.trim(),
        date_of_joining: document.getElementById("empDateOfJoining").value || null,
        status: document.getElementById("empStatus").value,
        educational_attainment: document.getElementById("empEducAttain").value,
        educational_institution: document.getElementById("empEducInstitution").value.trim(),
        educational_course: document.getElementById("empEducCourse").value.trim()
    };
}

async function rollbackEmployee(empId) {
    try {
        await supabaseClient.from("employees").delete().eq("id", empId);
    } catch (_) {}
}

async function saveEmployee() {
    const empData = collectEmployeeForm();
    const username = document.getElementById("empUsername").value.trim();
    const role = document.getElementById("empRole").value;
    const contactData = {
        contact_person: document.getElementById("empContactPerson").value.trim(),
        relationship: document.getElementById("empEmergencyRel").value.trim(),
        contact_number: document.getElementById("empEmergencyNo").value.trim()
    };

    if (!empData.first_name || !empData.middle_name || !empData.last_name) return alert("Please enter the employee's first, middle, and last name.");
    if (!username) return alert("Please enter a username for the account.");

    const btn = document.querySelector('#employeeFormModal .btn-primary');
    if (btn) btn.disabled = true;

    try {
        let empId = editingEmployeeId;

        if (!empId) {
            const { data: existingEmp } = await supabaseClient
                .from("employees")
                .select("id")
                .eq("employee_id", empData.employee_id)
                .maybeSingle();
            if (existingEmp) return alert(`An employee with Employee ID "${empData.employee_id}" already exists.`);

            const takenData = await accountAdmin("username-taken", { username });
            if (takenData.taken) return alert(`The username "${username}" is already taken.`);
        }

        if (pendingEmpImage) {
            const imagePrefix = empId ? empId : (empData.employee_id || "emp");
            const imageUrl = await uploadEmpImage(pendingEmpImage, imagePrefix);
            empData.profile_picture = imageUrl;
        }

        if (empId) {
            const { data: updatedEmp, error: empErr } = await supabaseClient
                .from("employees")
                .update(empData)
                .eq("id", empId)
                .select("id");
            if (empErr) throw empErr;
            if (!updatedEmp || updatedEmp.length === 0) {
                throw new Error("The employee details were not saved — the update was blocked.");
            }

            const empRecord = employees.find(e => e.employeeId === empId);
            if (empRecord && empRecord.accountId) {
                // accounts is read-only from the browser; role and username
                // changes go through the service-role function.
                await accountAdmin("update-account", { accountId: empRecord.accountId, username, role });
            }

            if (empRecord && empRecord.authUserId) {
                const oldEmail = usernameToEmail(empRecord.username || "");
                const newEmail = usernameToEmail(username);
                if (newEmail && newEmail !== oldEmail) {
                    const { data: updData, error: updErr } = await supabaseClient.functions.invoke("update-user", {
                        body: { authUserId: empRecord.authUserId, email: newEmail }
                    });
                    if (updErr) throw updErr;
                    if (!updData?.ok) throw new Error(updData?.error || "Failed to update login email.");
                }
            }
        } else {
            const { data: inserted, error: empErr } = await supabaseClient
                .from("employees")
                .insert(empData)
                .select();
            if (empErr || !inserted || inserted.length === 0) throw new Error(empErr?.message || "Failed to create employee record.");
            empId = inserted[0].id;

            const password = document.getElementById("empPassword").value;
            if (!password) throw new Error("Please set a password for the new account.");

            // Creates the login through the service-role function instead of a
            // browser sign-up, so public sign-ups can stay disabled in Supabase
            // Auth and the admin's own session is never disturbed.
            try {
                await accountAdmin("create-user", {
                    email: usernameToEmail(username),
                    password,
                    username,
                    role,
                    employeeId: empId
                });
            } catch (createErr) {
                await rollbackEmployee(empId);
                throw createErr;
            }
        }

        const { data: existing } = await supabaseClient
            .from("emergency_contacts")
            .select("id")
            .eq("employee_id", empId);

        if (existing && existing.length > 0) {
            const { error: contactErr } = await supabaseClient
                .from("emergency_contacts")
                .update(contactData)
                .eq("employee_id", empId);
            if (contactErr) throw contactErr;
        } else if (contactData.contact_person) {
            const { error: contactErr } = await supabaseClient
                .from("emergency_contacts")
                .insert({ ...contactData, employee_id: empId });
            if (contactErr) throw contactErr;
        }

        const modal = bootstrap.Modal.getInstance(document.getElementById("employeeFormModal"));
        if (modal) modal.hide();

        await reloadEmployees();
        alert(editingEmployeeId ? "Employee updated successfully." : "Employee and account created successfully.");
    } catch (err) {
        alert("Error saving employee: " + err.message);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function deleteEmployee(empId) {
    const emp = employees.find(e => e.employeeId === empId);
    if (!emp) return;
    const name = [emp.first_name, emp.middle_name, emp.last_name].filter(Boolean).join(" ") || "This employee";
    if (!confirm(`Delete ${name}? This will set their status to "Terminated".`)) return;
    try {
        const { data: updated, error: delErr } = await supabaseClient
            .from("employees")
            .update({ status: "Terminated" })
            .eq("id", empId)
            .select("id");
        if (delErr) throw delErr;
        if (!updated || updated.length === 0) {
            throw new Error("The status was not saved — the update was blocked.");
        }
        emp.status = "Terminated";
        refreshTable();
        updateStats(employees);

        // Terminated also means the login is closed, not just the row.
        try {
            await accountAdmin("set-status", { employeeId: empId, status: "Terminated" });
        } catch (banErr) {
            alert(`${name} marked as Terminated, but their login could not be disabled: ${banErr.message}`);
            return;
        }

        alert(`${name} marked as Terminated.`);
    } catch (err) {
        alert("Error deleting employee: " + err.message);
    }
}

async function reloadEmployees() {
    // The admin roster needs every account, which the RLS policy only allows
    // for admins - and only through the service-role function.
    const listData = await accountAdmin("list");
    const accounts = listData.accounts || [];

    employees = (accounts || [])
        .filter(a => a.employees)
        .map(a => {
            const e = a.employees;
            return {
                accountId: a.id,
                authUserId: a.auth_user_id,
                employeeId: e.id,
                employee_id: e.employee_id || "",
                first_name: e.first_name || "",
                middle_name: e.middle_name || "",
                last_name: e.last_name || "",
                gender: e.gender || "",
                date_of_birth: e.date_of_birth || "",
                marital_status: e.marital_status || "",
                blood_type: e.blood_type || "",
                address: e.address || "",
                contact_number: e.contact_number || "",
                email: e.email || "",
                position: e.position || "",
                team: e.team || "",
                sitrep_roles: Array.isArray(e.sitrep_roles) ? e.sitrep_roles : [],
                employment_type: e.employment_type || "",
                status: e.status || "Active",
                eligibility: e.eligibility || "",
                date_of_joining: e.date_of_joining || "",
                educational_attainment: e.educational_attainment || "",
                profile_picture: e.profile_picture || "",
                educational_institution: e.educational_institution || "",
                educational_course: e.educational_course || "",
                role: a.role || "staff",
                username: a.username
            };
        });

    const validIds = new Set(employees.map(e => e.employeeId));
    [...selectedEmployeeIds].forEach(id => { if (!validIds.has(id)) selectedEmployeeIds.delete(id); });
    refreshTable();
    updateStats(employees);
}

async function exportEmployees() {
    try {
        const listData = await accountAdmin("list");

        const [allLeaveRes, allEmergencyRes] = await Promise.all([
            supabaseClient.from("leave_requests").select("employee_id,status").eq("status", "Approved"),
            supabaseClient.from("emergency_contacts").select("employee_id,contact_person,relationship,contact_number")
        ]);
        if (allLeaveRes.error) throw allLeaveRes.error;
        if (allEmergencyRes.error) throw allEmergencyRes.error;
        const allLeave = allLeaveRes.data || [];
        const allAccounts = listData.accounts || [];
        const allEmergency = allEmergencyRes.data || [];

        const approvedCounts = {};
        (allLeave || []).forEach(l => {
            approvedCounts[l.employee_id] = (approvedCounts[l.employee_id] || 0) + 1;
        });

        const emergencyMap = {};
        (allEmergency || []).forEach(ec => {
            emergencyMap[ec.employee_id] = ec;
        });

        const rows = allAccounts
            .filter(a => a.employees)
            .map(a => {
                const e = a.employees;
                const ec = emergencyMap[e.id] || {};
                return {
                    employee_id: e.employee_id || "",
                    first_name: e.first_name || "",
                    middle_name: e.middle_name || "",
                    last_name: e.last_name || "",
                    gender: e.gender || "",
                    date_of_birth: e.date_of_birth || "",
                    marital_status: e.marital_status || "",
                    blood_type: e.blood_type || "",
                    address: e.address || "",
                    contact_number: e.contact_number || "",
                    email: e.email || "",
                    position: e.position || "",
                    team: teamDisplayLabel(e.team),
                    sitrep_roles: sitrepRoleLabels(e.sitrep_roles).join("; "),
                    employment_type: e.employment_type || "",
                    status: e.status || "Active",
                    eligibility: e.eligibility || "",
                    date_of_joining: e.date_of_joining || "",
                    educational_attainment: e.educational_attainment || "",
                    educational_institution: e.educational_institution || "",
                    educational_course: e.educational_course || "",
                    role: a.role || "staff",
                    username: a.username || "",
                    ec_contact_person: ec.contact_person || "",
                    ec_relationship: ec.relationship || "",
                    ec_contact_number: ec.contact_number || "",
                    approved_leaves: approvedCounts[e.id] || 0
                };
            });

        const fields = [
            "employee_id","first_name","middle_name","last_name","gender","date_of_birth","marital_status","blood_type",
            "address","contact_number","email",
            "position","team","sitrep_roles","employment_type","status","eligibility","date_of_joining","educational_attainment","educational_institution","educational_course",
            "role","username",
            "ec_contact_person","ec_relationship","ec_contact_number",
            "approved_leaves"
        ];
        const headers = [
            "Employee ID","First Name","Middle Name","Last Name","Gender","Date of Birth","Marital Status","Blood Type",
            "Address","Contact Number","Email",
            "Position","Team","SITREP Roles","Employment Type","Status","Eligibility","Date of Joining","Educational Attainment","Institution / University","Course / Major",
            "Role","Username",
            "Emergency Contact Person","Emergency Relationship","Emergency Contact Number",
            "Approved Leaves"
        ];
        const csvContent = [headers.join(","), ...rows.map(r =>
            fields.map(f => `"${(r[f] ?? "").toString().replace(/"/g,'""')}"`).join(",")
        )].join("\n");

        const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        const now = new Date();
        const ts = now.getFullYear() + "-" + String(now.getMonth()+1).padStart(2,"0") + "-" + String(now.getDate()).padStart(2,"0") + "_" + String(now.getHours()).padStart(2,"0") + "-" + String(now.getMinutes()).padStart(2,"0") + "-" + String(now.getSeconds()).padStart(2,"0");
        a.download = ts + "_employees_export.csv";
        a.click();
        URL.revokeObjectURL(a.href);
    } catch (err) {
        alert("Export failed: " + err.message);
    }
}

async function openViewModal(empId) {
    const body = document.getElementById("viewModalBody");
    body.innerHTML = '<div class="text-center text-muted py-4">Loading...</div>';
    new bootstrap.Modal(document.getElementById("viewModal")).show();

    try {
        const emp = employees.find(e => e.employeeId === empId);
        if (!emp) { body.innerHTML = '<div class="text-danger">Employee not found.</div>'; return; }

        const { data: emergency } = await supabaseClient
            .from("emergency_contacts")
            .select("*")
            .eq("employee_id", empId);
        const ec = emergency && emergency.length > 0 ? emergency[0] : {};

        currentViewEmployee = emp;
        currentViewEmergency = ec;

        const val = v => escapeHtml(v ?? "—");

        body.innerHTML = `
            <div class="row g-2 small" id="viewModalContent">
                <div class="col-12 text-center mb-3">
                    <img src="${escapeHtml(emp.profile_picture || 'assets/images/img_placeholder.jpg')}" alt="Profile" style="width:100px;height:100px;object-fit:cover;border-radius:50%;border:2px solid #dee2e6;">
                </div>
                <div class="col-12"><div class="fw-bold text-primary" style="font-size:0.95rem">Personal Information</div></div>
                <div class="col-sm-6"><strong>First Name:</strong> ${val(emp.first_name)}</div>
                <div class="col-sm-6"><strong>Middle Name:</strong> ${val(emp.middle_name)}</div>
                <div class="col-sm-6"><strong>Last Name:</strong> ${val(emp.last_name)}</div>
                <div class="col-sm-6"><strong>Gender:</strong> ${val(emp.gender)}</div>
                <div class="col-sm-6"><strong>Date of Birth:</strong> ${val(emp.date_of_birth)}</div>
                <div class="col-sm-6"><strong>Marital Status:</strong> ${val(emp.marital_status)}</div>
                <div class="col-sm-6"><strong>Blood Type:</strong> ${val(emp.blood_type)}</div>
                <div class="col-12"><strong>Address:</strong> ${val(emp.address)}</div>
                <div class="col-sm-6"><strong>Contact Number:</strong> ${val(emp.contact_number)}</div>
                <div class="col-sm-6"><strong>Email:</strong> ${val(emp.email)}</div>
                <div class="col-12"><hr class="my-2"></div>

                <div class="col-12"><div class="fw-bold text-primary" style="font-size:0.95rem">Employment Details</div></div>
                <div class="col-sm-4"><strong>Employee ID:</strong> ${val(emp.employee_id)}</div>
                <div class="col-sm-4"><strong>Position:</strong> ${val(emp.position)}</div>
                <div class="col-sm-4"><strong>Employment Type:</strong> ${val(emp.employment_type)}</div>
                <div class="col-sm-4"><strong>Team Assignment:</strong> ${val(teamDisplayLabel(emp.team))}</div>
                <div class="col-sm-4"><strong>SITREP Roles:</strong> ${val(sitrepRoleLabels(emp.sitrep_roles).join(", ") || "—")}</div>
                <div class="col-sm-4"><strong>Status:</strong> ${val(emp.status)}</div>
                <div class="col-sm-4"><strong>Eligibility:</strong> ${val(emp.eligibility)}</div>
                <div class="col-sm-4"><strong>Date of Joining:</strong> ${val(emp.date_of_joining)}</div>
                <div class="col-12"><strong>Educational Attainment:</strong> ${val(emp.educational_attainment)}</div>
                <div class="col-sm-6"><strong>Institution / University:</strong> ${val(emp.educational_institution)}</div>
                <div class="col-sm-6"><strong>Course / Major:</strong> ${val(emp.educational_course)}</div>
                <div class="col-12"><hr class="my-2"></div>

                <div class="col-12"><div class="fw-bold text-primary" style="font-size:0.95rem">Emergency Contact</div></div>
                <div class="col-sm-4"><strong>Contact Person:</strong> ${val(ec.contact_person)}</div>
                <div class="col-sm-4"><strong>Relationship:</strong> ${val(ec.relationship)}</div>
                <div class="col-sm-4"><strong>Contact Number:</strong> ${val(ec.contact_number)}</div>
            </div>
        `;
    } catch (err) {
        body.innerHTML = '<div class="text-danger">Error loading details: ' + escapeHtml(err.message) + '</div>';
    }
}

function openEmployeeForm() {
    if (!currentViewEmployee) return alert("No employee selected.");
    sessionStorage.setItem("employeeFormData", JSON.stringify({
        employee_id: currentViewEmployee.employee_id || "",
        first_name: currentViewEmployee.first_name || "",
        middle_name: currentViewEmployee.middle_name || "",
        last_name: currentViewEmployee.last_name || "",
        gender: currentViewEmployee.gender || "",
        date_of_birth: currentViewEmployee.date_of_birth || "",
        marital_status: currentViewEmployee.marital_status || "",
        blood_type: currentViewEmployee.blood_type || "",
        address: currentViewEmployee.address || "",
        contact_number: currentViewEmployee.contact_number || "",
        email: currentViewEmployee.email || "",
        position: currentViewEmployee.position || "",
        employment_type: currentViewEmployee.employment_type || "",
        eligibility: currentViewEmployee.eligibility || "",
        date_of_joining: currentViewEmployee.date_of_joining || "",
        status: currentViewEmployee.status || "Active",
        educational_attainment: currentViewEmployee.educational_attainment || "",
        educational_institution: currentViewEmployee.educational_institution || "",
        educational_course: currentViewEmployee.educational_course || "",
        profile_picture: currentViewEmployee.profile_picture || "",
        username: currentViewEmployee.username || "",
        contact_person: currentViewEmergency.contact_person || "",
        emergency_rel: currentViewEmergency.relationship || "",
        emergency_no: currentViewEmergency.contact_number || ""
    }));
    window.open("employee-form.html", "_blank");
}

function escapeHtml(str) {
    if (!str) return "";
    const div = document.createElement("div");
    div.appendChild(document.createTextNode(str));
    return div.innerHTML;
}

const ADMIN_PAGE_TITLES = {
    employees: "Employee Management",
    "sitrep-insights": "SITREP Insights",
    "team-dashboard": "Team Dashboard",
    "employee-dashboard": "Employee Dashboard",
    leave: "Leave Requests",
    accounts: "Accounts",
    settings: "Settings"
};

function switchPage(page) {
    document.querySelectorAll(".page-section").forEach(el => el.classList.add("d-none"));
    const target = document.getElementById("page-" + page);
    if (target) target.classList.remove("d-none");

    document.querySelectorAll(".sidebar .nav-link").forEach(el => {
        el.classList.remove("active");
        el.removeAttribute("aria-current");
    });
    const link = document.querySelector(`.sidebar .nav-link[data-page="${page}"]`);
    if (link) {
        link.classList.add("active");
        link.setAttribute("aria-current", "page");
    }

    const titleEl = document.getElementById("topbarPageTitle");
    if (titleEl) titleEl.textContent = ADMIN_PAGE_TITLES[page] || "Admin";

    if (page === "leave") loadLeaveRequests();
    if (page === "sitrep-insights") loadSitrepDashboard();
    if (page === "team-dashboard") loadTeamDashboard();
    if (page === "employee-dashboard") loadEmployeeDashboard();

    if (window.innerWidth < 768) toggleSidebar(false);
    window.scrollTo(0, 0);
}

function toggleSidebar(force) {
    const sidebar = document.getElementById("sidebar");
    const backdrop = document.getElementById("sidebarBackdrop");
    const toggleBtn = document.getElementById("sidebarToggleBtn");
    if (window.innerWidth >= 768) {
        const collapsed = force !== undefined ? !!force : !sidebar.classList.contains("collapsed");
        sidebar.classList.toggle("collapsed", collapsed);
        sidebar.classList.remove("show");
        if (backdrop) backdrop.classList.remove("show");
        document.body.classList.remove("sidebar-open");
        if (toggleBtn) toggleBtn.setAttribute("aria-expanded", String(!collapsed));
        return;
    }
    const isShowing = sidebar.classList.toggle("show", force ?? undefined);
    if (backdrop) backdrop.classList.toggle("show", isShowing);
    document.body.classList.toggle("sidebar-open", isShowing);
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", String(isShowing));
}

window.addEventListener("resize", function () {
    if (window.innerWidth >= 768) {
        document.body.classList.remove("sidebar-open");
        const backdrop = document.getElementById("sidebarBackdrop");
        if (backdrop) backdrop.classList.remove("show");
    }
});

document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && window.innerWidth < 768) {
        const sidebar = document.getElementById("sidebar");
        if (sidebar && sidebar.classList.contains("show")) toggleSidebar(false);
    }
});

let leaveRequests = [];
let filteredLeaveRequests = [];
let leaveCurrentPage = 1;
const leavePageSize = 20;

async function loadLeaveRequests() {
    try {
        const { data, error } = await supabaseClient
            .from("leave_requests")
            .select("*,employees(first_name,middle_name,last_name,employee_id)")
            .order("created_at", { ascending: false });
        if (error) throw error;
        leaveRequests = data || [];
        filterLeaveTable();
    } catch (err) {
        console.error("Failed to load leave requests:", err);
        document.getElementById("leaveTableBody").innerHTML =
            '<tr><td colspan="8" class="text-center text-danger py-4">Failed to load: ' + err.message + '</td></tr>';
    }
}

function filterLeaveTable() {
    leaveCurrentPage = 1;
    const q = document.getElementById("leaveSearchInput").value.toLowerCase().trim();
    const status = document.getElementById("leaveStatusFilter").value;
    filteredLeaveRequests = leaveRequests.filter(l => {
        const emp = l.employees || {};
        const name = [emp.first_name, emp.middle_name, emp.last_name].filter(Boolean).join(" ").toLowerCase();
        if (q && !name.includes(q)) return false;
        if (status && l.status !== status) return false;
        return true;
    });
    renderLeaveTable();
    renderLeavePagination();
}

function renderLeavePagination() {
    const totalPages = Math.ceil(filteredLeaveRequests.length / leavePageSize);
    const el = document.getElementById("leavePagination");
    if (!el) return;
    if (totalPages <= 1) {
        el.innerHTML = "";
        return;
    }
    let html = '<nav><ul class="pagination pagination-sm justify-content-center mb-0 mt-0">';
    html += `<li class="page-item ${leaveCurrentPage === 1 ? 'disabled' : ''}">
        <a class="page-link" href="#" onclick="goToLeavePage(${leaveCurrentPage - 1}); return false;">«</a></li>`;
    for (let i = 1; i <= totalPages; i++) {
        html += `<li class="page-item ${i === leaveCurrentPage ? 'active' : ''}">
            <a class="page-link" href="#" onclick="goToLeavePage(${i}); return false;">${i}</a></li>`;
    }
    html += `<li class="page-item ${leaveCurrentPage === totalPages ? 'disabled' : ''}">
        <a class="page-link" href="#" onclick="goToLeavePage(${leaveCurrentPage + 1}); return false;">»</a></li>`;
    html += '</ul></nav>';
    el.innerHTML = html;
}

function goToLeavePage(n) {
    const totalPages = Math.ceil(filteredLeaveRequests.length / leavePageSize);
    if (n < 1 || n > totalPages) return;
    leaveCurrentPage = n;
    renderLeaveTable();
    renderLeavePagination();
}

function renderLeaveTable() {
    const tbody = document.getElementById("leaveTableBody");
    const data = filteredLeaveRequests;
    if (!data.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted py-4">No leave requests found.</td></tr>';
        return;
    }
    const start = (leaveCurrentPage - 1) * leavePageSize;
    const pageData = data.slice(start, start + leavePageSize);
    tbody.innerHTML = pageData.map(l => {
        const emp = l.employees || {};
        const name = tableName(emp);
        const empId = emp.employee_id || "—";
        const badgeCls = l.status === "Approved" ? "bg-success"
            : l.status === "Rejected" ? "bg-danger"
            : "bg-warning text-dark";

        let actions = "";
        if (l.status === "Pending") {
            actions = `<div class="d-flex gap-1 justify-content-end">
                <button class="btn btn-success btn-sm py-0" onclick="approveLeave(${l.id})" title="Approve">
                    <i class="fa-solid fa-check"></i>
                </button>
                <button class="btn btn-danger btn-sm py-0" onclick="rejectLeave(${l.id})" title="Reject">
                    <i class="fa-solid fa-times"></i>
                </button>
            </div>`;
        } else {
            actions = "<span class='text-muted small'>—</span>";
        }

        return `<tr>
            <td data-label="Employee" class="fw-medium">${escapeHtml(name)}</td>
            <td data-label="Employee ID">${escapeHtml(empId)}</td>
            <td data-label="Leave Type">${escapeHtml(l.leave_type)}</td>
            <td data-label="Start" class="d-none d-sm-table-cell">${l.start_date}</td>
            <td data-label="End" class="d-none d-sm-table-cell">${l.end_date}</td>
            <td data-label="Reason" class="d-none d-md-table-cell">${escapeHtml(l.reason || "—")}</td>
            <td data-label="Status"><span class="badge ${badgeCls}">${l.status}</span></td>
            <td data-label="Actions" class="text-end">${actions}</td>
        </tr>`;
    }).join("");
}

async function approveLeave(id) {
    if (!confirm("Approve this leave request?")) return;
    try {
        const req = leaveRequests.find(l => l.id === id);
        if (req) {
            // Approving leave must only move someone who is Active to On
            // Leave. A Terminated or Resigned employee keeps their status.
            const { error: empErr } = await supabaseClient
                .from("employees")
                .update({ status: "On Leave" })
                .eq("id", req.employee_id)
                .eq("status", "Active");
            if (empErr) throw empErr;
        }
        const { error: leaveErr } = await supabaseClient
            .from("leave_requests")
            .update({ status: "Approved", updated_at: new Date().toISOString() })
            .eq("id", id);
        if (leaveErr) throw leaveErr;
        if (req) req.status = "Approved";
        filterLeaveTable();
    } catch (err) {
        alert("Error approving leave: " + err.message);
    }
}

async function restoreExpiredLeaves() {
    const today = new Date().toISOString().split("T")[0];
    try {
        const { data: expired } = await supabaseClient
            .from("leave_requests")
            .select("employee_id")
            .eq("status", "Approved")
            .lt("end_date", today);

        const empIds = [...new Set((expired || []).map(r => r.employee_id))];
        if (!empIds.length) return;

        // Only an employee the leave actually put on leave goes back to Active.
        // Without the status filter this ran over every expired leave and
        // resurrected Terminated and Resigned employees on each page load.
        const { data: restored, error: restoreErr } = await supabaseClient
            .from("employees")
            .update({ status: "Active" })
            .in("id", empIds)
            .eq("status", "On Leave")
            .select("id");
        if (restoreErr) {
            console.error("Restore error:", restoreErr);
            return;
        }

        // .select() reports which rows really changed, so the local copy only
        // follows the database instead of assuming every id was updated.
        const restoredIds = new Set((restored || []).map(r => r.id));
        if (!restoredIds.size) return;

        employees.forEach(e => {
            if (restoredIds.has(e.employeeId)) e.status = "Active";
        });
        refreshTable();
        updateStats(employees);
    } catch (_) {}
}

async function rejectLeave(id) {
    if (!confirm("Reject this leave request?")) return;
    try {
        const { error: rejectErr } = await supabaseClient
            .from("leave_requests")
            .update({ status: "Rejected", updated_at: new Date().toISOString() })
            .eq("id", id);
        if (rejectErr) throw rejectErr;
        const req = leaveRequests.find(l => l.id === id);
        if (req) req.status = "Rejected";
        filterLeaveTable();
    } catch (err) {
        alert("Error rejecting leave: " + err.message);
    }
}

document.addEventListener("DOMContentLoaded", function () {
    switchPage("employees");
});
