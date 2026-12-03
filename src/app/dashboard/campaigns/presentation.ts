import type {
  Campaign,
  CampaignAssignment,
  CampaignStatus,
} from "@/lib/types/database";

export const campaignLabels: Record<string, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  active: "Collecting responses",
  closed: "Closed",
  archived: "Archived",
};

export const responseLabels: Record<string, string> = {
  pending: "Not sent",
  sent: "Not started",
  opened: "Opened",
  started: "In progress",
  submitted: "Complete",
  bounced: "Delivery failed",
  revoked: "Access closed",
};

export function responseProgress(
  assignments: Pick<CampaignAssignment, "status">[],
) {
  const complete = assignments.filter((a) => a.status === "submitted").length;
  const inProgress = assignments.filter((a) => a.status === "started").length;
  const notStarted = assignments.filter((a) =>
    ["pending", "sent", "opened"].includes(a.status),
  ).length;
  const attention = assignments.filter((a) => a.status === "bounced").length;
  const revoked = assignments.filter((a) => a.status === "revoked").length;
  return {
    total: assignments.length,
    complete,
    inProgress,
    notStarted,
    attention,
    revoked,
    outstanding: inProgress + notStarted,
    percent: assignments.length
      ? Math.round((complete / assignments.length) * 100)
      : 0,
  };
}

export function campaignDate(
  value: string,
  timezone = "Europe/London",
  includeTime = false,
) {
  return new Date(value).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: timezone,
    ...(includeTime
      ? { hour: "2-digit", minute: "2-digit", timeZoneName: "short" as const }
      : {}),
  });
}

/** ISO calendar date in the campaign's named timezone, for date inputs/RPCs. */
export function campaignLocalDate(value: string | null, timezone: string): string {
  if (!value) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function reminderSummary(settings: Record<string, unknown>): string {
  const days = Number(settings?.cadenceDays);
  if (settings?.enabled !== true || settings?.strategy !== "cadence" || !Number.isFinite(days) || days <= 0)
    return "Automatic reminders off";
  return `Every ${days} ${days === 1 ? "day" : "days"} for outstanding responses`;
}

export function campaignTypeLabel(type: Campaign["campaign_type"]): string {
  return type === "feedback_360"
    ? "Anonymous 360"
    : "Annual appraisal";
}

export type SetupStep = {
  key: string;
  label: string;
  done: boolean;
};

export type SetupCompleteness = {
  steps: SetupStep[];
  doneCount: number;
  total: number;
  percent: number;
  ready: boolean;
  nextLabel: string;
};

/** Genuine draft setup completeness — not a cosmetic wizard. */
export function setupCompleteness(input: {
  campaign: Pick<Campaign, "campaign_type" | "template_id" | "name" | "settings" | "opens_at" | "closes_at"> & Partial<Pick<Campaign, "form_started_at" | "questions_frozen_at">>;
  subjectCount: number;
  assignmentCount: number;
  questionCount: number;
}): SetupCompleteness {
  const is360 = input.campaign.campaign_type === "feedback_360";
  const hasPeople = is360
    ? input.subjectCount === 1 && input.assignmentCount >= 5
    : input.subjectCount > 0 && input.assignmentCount >= 1;
  const hasQuestions = input.questionCount > 0 && !!(input.campaign.form_started_at || input.campaign.questions_frozen_at || input.campaign.template_id);
  const mode = input.campaign.settings?.draft_delivery_mode;
  const hasTiming = (mode === "now" || (mode === "later" && !!input.campaign.opens_at && new Date(input.campaign.opens_at).getTime() > Date.now())) &&
    (!input.campaign.closes_at || new Date(input.campaign.closes_at).getTime() > (mode === "later" && input.campaign.opens_at ? new Date(input.campaign.opens_at).getTime() : Date.now()));
  const steps: SetupStep[] = is360
    ? [
        { key: "details", label: "Details", done: !!input.campaign.name.trim() },
        {
          key: "people",
          label: "Subject & reviewers",
          done: hasPeople,
        },
        { key: "questions", label: "Questions", done: hasQuestions },
        { key: "timing", label: "Timing", done: hasTiming },
      ]
    : [
        { key: "details", label: "Details", done: !!input.campaign.name.trim() },
        { key: "people", label: "People", done: hasPeople },
        { key: "questions", label: "Questions", done: hasQuestions },
        { key: "timing", label: "Timing", done: hasTiming },
      ];

  const doneCount = steps.filter((s) => s.done).length;
  const ready = !!input.campaign.name.trim() && hasPeople && hasQuestions && hasTiming;
  let nextLabel = "Continue setup";
  if (!hasPeople) {
    nextLabel = is360 ? "Add reviewers" : "Add people";
  } else if (!hasQuestions) {
    nextLabel = "Choose questions";
  } else if (!hasTiming) {
    nextLabel = "Set timing";
  } else {
    nextLabel = "Review and send";
  }

  return {
    steps,
    doneCount,
    total: steps.length,
    percent: Math.round((doneCount / steps.length) * 100),
    ready,
    nextLabel,
  };
}

export type AttentionKind =
  | "needs_setup"
  | "ready_to_send"
  | "scheduled"
  | "collecting"
  | "delivery_issue"
  | "ready_to_close"
  | "view_results";

export type AttentionItem = {
  campaign: Campaign;
  kind: AttentionKind;
  title: string;
  detail: string;
  actionLabel: string;
  priority: number;
};

export function buildAttentionItems(
  campaigns: Campaign[],
  assignments: CampaignAssignment[],
  subjectCounts: Record<string, number>,
  questionCounts: Record<string, number> = {},
  valid360ReviewerCounts: Record<string, number> = {},
): AttentionItem[] {
  const items: AttentionItem[] = [];

  for (const campaign of campaigns) {
    const campAssignments = assignments.filter(
      (a) => a.campaign_id === campaign.id,
    );
    const progress = responseProgress(campAssignments);
    const subjects = subjectCounts[campaign.id] ?? 0;
    const is360 = campaign.campaign_type === "feedback_360";
    const setup = setupCompleteness({
      campaign,
      subjectCount: subjects,
      assignmentCount: is360 ? ((valid360ReviewerCounts[campaign.id] ?? 0) === campAssignments.length ? campAssignments.length : 0) : campAssignments.filter((a) => a.status === "pending").length,
      questionCount: questionCounts[campaign.id] ?? (campaign.form_started_at || campaign.questions_frozen_at ? 0 : (questionCounts[campaign.template_id ?? ""] ?? 0)),
    });

    if (campaign.status === "draft") {
      if (setup.ready) {
        items.push({
          campaign,
          kind: "ready_to_send",
          title: campaign.name,
          detail: is360
            ? `${campAssignments.length} reviewers`
            : `${subjects} ${subjects === 1 ? "person" : "people"}`,
          actionLabel: "Review",
          priority: 20,
        });
      } else {
        items.push({
          campaign,
          kind: "needs_setup",
          title: campaign.name,
          detail: `${setup.percent}% ready · ${setup.nextLabel}`,
          actionLabel: setup.nextLabel === "Review and send" ? "Review" : setup.nextLabel,
          priority: 10,
        });
      }
      continue;
    }

    if (campaign.status === "scheduled") {
      items.push({
        campaign,
        kind: "scheduled",
        title: campaign.name,
        detail: campaign.opens_at
          ? `Sends ${campaignDate(campaign.opens_at, campaign.timezone, true)}`
          : "Scheduled to send",
        actionLabel: "Open",
        priority: 30,
      });
      continue;
    }

    if (campaign.status === "active") {
      if (progress.attention > 0) {
        items.push({
          campaign,
          kind: "delivery_issue",
          title: campaign.name,
          detail: `${progress.attention} invitation${progress.attention === 1 ? "" : "s"} failed`,
          actionLabel: "Fix",
          priority: 5,
        });
      }

      if (progress.outstanding > 0) {
        items.push({
          campaign,
          kind: "collecting",
          title: campaign.name,
          detail: `${progress.complete}/${progress.total}`,
          actionLabel: "Open",
          priority: 40,
        });
      } else if (progress.total > 0 && progress.complete === progress.total) {
        items.push({
          campaign,
          kind: "ready_to_close",
          title: campaign.name,
          detail: `${progress.complete}/${progress.total} · Ready to close`,
          actionLabel: "Close",
          priority: 25,
        });
      } else {
        items.push({
          campaign,
          kind: "collecting",
          title: campaign.name,
          detail: progress.total > 0 ? `${progress.complete}/${progress.total}` : "Collecting",
          actionLabel: "Open",
          priority: 45,
        });
      }
      continue;
    }

    if (campaign.status === "closed" && progress.complete > 0) {
      items.push({
        campaign,
        kind: "view_results",
        title: campaign.name,
        detail: `${progress.complete}/${progress.total}`,
        actionLabel: "Results",
        priority: 60,
      });
    }
  }

  return items.sort((a, b) => a.priority - b.priority);
}

/** One row per campaign for Home — keep the highest-priority attention signal. */
export function dedupeAttentionByCampaign(
  items: AttentionItem[],
): AttentionItem[] {
  const best = new Map<string, AttentionItem>();
  for (const item of items) {
    const prev = best.get(item.campaign.id);
    if (!prev || item.priority < prev.priority) {
      best.set(item.campaign.id, item);
    }
  }
  return [...best.values()].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return (
      new Date(b.campaign.updated_at ?? b.campaign.created_at).getTime() -
      new Date(a.campaign.updated_at ?? a.campaign.created_at).getTime()
    );
  });
}

export const HOME_WORK_LIMIT = 8;

export function homeWorkBadge(kind: AttentionKind): string {
  switch (kind) {
    case "needs_setup":
      return "Draft";
    case "ready_to_send":
      return "Ready to send";
    case "scheduled":
      return "Scheduled";
    case "collecting":
      return "Collecting";
    case "delivery_issue":
      return "Delivery issue";
    case "ready_to_close":
      return "Ready to close";
    case "view_results":
      return "Complete";
  }
}

export function homeWorkAction(kind: AttentionKind): string {
  switch (kind) {
    case "needs_setup":
      return "Continue";
    case "ready_to_send":
      return "Review";
    case "delivery_issue":
      return "Fix";
    case "ready_to_close":
      return "Close";
    case "view_results":
      return "View results";
    default:
      return "Open";
  }
}

export function homeWorkHref(item: AttentionItem): string {
  if (item.kind === "view_results") {
    return `/dashboard/campaigns/${item.campaign.id}/results`;
  }
  return `/dashboard/campaigns/${item.campaign.id}`;
}

/** Second-line metadata for Home Your work rows. */
export function homeWorkMeta(item: AttentionItem): string {
  const type = campaignTypeLabel(item.campaign.campaign_type);
  const detail = item.detail?.trim();
  if (!detail || detail === "—") return type;

  // Collecting / results counts arrive as "3/8" — prefer readable copy.
  const count = detail.match(/^(\d+)\/(\d+)$/);
  if (count) {
    const done = count[1];
    const total = count[2];
    return `${type} · ${done} of ${total} responses`;
  }

  if (detail.startsWith(type)) return detail;
  return `${type} · ${detail}`;
}

/**
 * Status colour semantics:
 * - accent (green): live / collecting / scheduled
 * - ready (neutral): waiting for the user to send / close
 * - neutral (grey): draft / unfinished setup
 * - warn (red): delivery / genuine error
 * - muted: completed / archived
 */
export function statusTone(
  status: CampaignStatus | AttentionKind,
): "neutral" | "accent" | "ready" | "warn" | "muted" {
  if (status === "delivery_issue") return "warn";
  if (status === "ready_to_send" || status === "ready_to_close") return "ready";
  if (
    status === "active" ||
    status === "collecting" ||
    status === "scheduled"
  )
    return "accent";
  if (status === "closed" || status === "view_results" || status === "archived")
    return "muted";
  // draft, needs_setup, and unknown → neutral
  return "neutral";
}

/** People get at least this many days between invitations and the close date. */
export const MIN_RESPONSE_DAYS = 3;

/** Earliest close date (YYYY-MM-DD) for a send date, or for today when sending now. */
export function earliestCloseDate(sendDate: string, timezone: string, now = new Date()): string {
  const start = sendDate || campaignLocalDate(now.toISOString(), timezone);
  const [y, m, d] = start.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + MIN_RESPONSE_DAYS)).toISOString().slice(0, 10);
}

/** Bounds for moving a live/closed campaign's close date: tomorrow onwards, defaulting to the current date or two weeks out. */
export function extendDateBounds(closesAt: string | null, timezone: string, now = Date.now()): { earliest: string; suggested: string } {
  const day = 24 * 60 * 60 * 1000;
  const local = (ms: number) => campaignLocalDate(new Date(ms).toISOString(), timezone);
  const current = closesAt ? new Date(closesAt).getTime() : 0;
  return {
    earliest: local(now + day),
    suggested: current > now + day ? local(current) : local(now + 14 * day),
  };
}
