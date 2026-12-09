package main

import (
	"slices"
	"strings"
)

type quotaStatus struct {
	exhausted bool
	available bool
	reset     int64
}

func quotaAt(r M, at int64) quotaStatus {
	var result quotaStatus
	observed := int64(num(r["observed"]))
	if yes(r["quotaStale"]) || observed <= 0 || at-observed >= 120000 {
		return result
	}
	unknownReset := false
	for _, b := range maps(r["buckets"]) {
		blocked, applies := b["blocksAccount"].(bool)
		if !applies {
			continue
		}
		if !blocked {
			result.available = true
			continue
		}
		reset := int64(num(b["reset"]))
		if reset == 0 || reset > at {
			result.exhausted = true
			unknownReset = unknownReset || reset == 0
			result.reset = max(result.reset, reset)
		}
	}
	if result.exhausted {
		result.available = false
	}
	// Every exhausted window must recover before this account can run again.
	if unknownReset {
		result.reset = 0
	}
	return result
}

func (q queries) cooldown(id string) M {
	return q.one("SELECT untilTime FROM cooldowns WHERE accountId=? AND (untilTime IS NULL OR untilTime>?)", id, now())
}

func (q queries) saveCooldown(id string, reset, observed, started int64) {
	// A probe already in flight when a run hit quota cannot supersede that run's receipt.
	q.exec(`INSERT INTO cooldowns(accountId,untilTime,blockedAt) VALUES(?,nullif(?,0),?)
		ON CONFLICT(accountId) DO UPDATE SET untilTime=excluded.untilTime,blockedAt=excluded.blockedAt
		WHERE cooldowns.blockedAt<=?`, id, reset, observed, started)
}

func (q queries) observeAvailability(id string, started int64) {
	r := q.account(id)
	if r["state"] != "ready" && r["state"] != "desktop" {
		return
	}
	at := now()
	status := quotaAt(r, at)
	observed := int64(num(r["observed"]))
	if status.exhausted {
		q.saveCooldown(id, status.reset, observed, min(started, observed))
	} else if status.available {
		q.exec("DELETE FROM cooldowns WHERE accountId=? AND untilTime IS NULL AND blockedAt<?", id, min(started, observed))
	}
	wake := at
	if c := q.cooldown(id); c != nil {
		if c["untilTime"] == nil {
			return
		}
		wake = int64(num(c["untilTime"]))
	}
	q.exec(`UPDATE tasks SET wake=? WHERE state='waiting' AND retryAccountId IS NULL AND (wake IS NULL OR wake>?)
		AND projectId IN (SELECT p.id FROM projects p,json_each(p.route) r WHERE r.value=?)
		AND (?<>'api' OR projectId IN (SELECT projectId FROM api_projects WHERE accountId=?))`,
		wake, wake, id, r["connection"], id)
}

func nextRouteAccount(route []string, tried map[string]bool, retry string) string {
	if retry != "" && !tried[retry] && slices.Contains(route, retry) {
		return retry
	}
	for _, id := range route {
		if !tried[id] {
			return id
		}
	}
	return ""
}

type routeWait struct {
	reasons []string
	cooled  map[string]bool
	// skipped carries the same decisions as reasons with a code, so the interface can word them in its own language.
	skipped []M
}

func (w *routeWait) note(r M, code, text string) {
	w.reasons = append(w.reasons, text)
	w.skipped = append(w.skipped, M{"accountId": r["id"], "account": r["label"], "code": code, "detail": str(r["detail"]), "until": r["cooldownUntil"]})
}

func runFallbackReason(label, outcome string) string {
	switch outcome {
	case "quota":
		return label + " 可用额度已耗尽"
	case "auth":
		return label + " 登录身份需要重新核对"
	}
	return ""
}

func (q queries) handoffReasons(task, account string, skipped []string) []string {
	if len(skipped) > 0 {
		return skipped
	}
	// Waking a waiting turn starts a new scheduler pass. An earlier turn's failure belongs to its own request.
	prev := q.one(`SELECT r.accountId,r.outcome,a.label FROM events e JOIN runs r ON r.id=e.runId JOIN accounts a ON a.id=r.accountId
		WHERE e.taskId=? AND e.kind='handoff' AND e.id>(SELECT coalesce(max(id),0) FROM events WHERE taskId=? AND kind='request')
		ORDER BY e.id DESC LIMIT 1`, task, task)
	if prev != nil && prev["accountId"] != account {
		if reason := runFallbackReason(str(prev["label"]), str(prev["outcome"])); reason != "" {
			return []string{reason}
		}
	}
	return nil
}

func (w *routeWait) runnable(r M, manual bool) bool {
	if (manual || r["state"] == "desktop") && desktopReady(r) {
		return true
	}
	if !manual && (r["state"] == "ready" || r["state"] == "local" && r["provider"] == "deepseek" && yes(r["localProfile"]) && r["nativeSubject"] == "") {
		return true
	}
	w.note(r, "state:"+str(r["state"]), str(r["label"])+" · "+first(str(r["detail"]), "需要核对账号连接"))
	return false
}

func (w *routeWait) skip(r M, paidAccounts []string) bool {
	if r["connection"] == "api" && !slices.Contains(paidAccounts, str(r["id"])) {
		w.note(r, "metered", str(r["label"])+" · 项目尚未启用此付费 API")
		return true
	}
	if yes(r["cooling"]) {
		w.note(r, "cooling", str(r["label"])+" 额度冷却中")
		w.cooled[str(r["id"])] = true
		return true
	}
	return false
}

func routePreview(project M, accounts map[string]M) M {
	route := list(project["route"])
	if len(route) == 0 {
		return M{"mode": "empty"}
	}
	paid := list(project["paidAccountIds"])
	wait := routeWait{cooled: map[string]bool{}}
	var wake int64
	for _, id := range route {
		r := accounts[id]
		if r == nil {
			continue
		}
		if wait.skip(r, paid) {
			if reset := int64(num(r["cooldownUntil"])); wait.cooled[id] && reset > 0 && (wake == 0 || reset < wake) {
				wake = reset
			}
			continue
		}
		mode := "auto"
		switch {
		case r["state"] == "unknown":
			// Sending verifies this account before the scheduler considers the following one.
			mode = "verify"
		case !wait.runnable(r, false):
			continue
		case r["state"] == "desktop":
			mode = "desktop"
		}
		return M{"mode": mode, "account": r["label"], "accountId": id, "reason": strings.Join(wait.reasons, "\n"), "skipped": wait.skipped, "position": slices.Index(route, id)}
	}
	preview := M{"mode": "waiting", "reason": strings.Join(wait.reasons, "\n"), "skipped": wait.skipped}
	if wake > 0 {
		preview["wake"] = wake
	}
	return preview
}

func (w *routeWait) nextWake(q queries, route []string) any {
	var earliest int64
	for _, id := range route {
		if !w.cooled[id] {
			continue
		}
		c := q.cooldown(id)
		if c == nil {
			return now()
		}
		if reset := int64(num(c["untilTime"])); reset > 0 && (earliest == 0 || reset < earliest) {
			earliest = reset
		}
	}
	if earliest > 0 {
		return earliest
	}
	return nil
}
