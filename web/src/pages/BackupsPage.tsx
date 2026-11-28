import { useEffect, useState } from "react";
import { Alert, Button, Card, Descriptions, Grid, Input, List, Modal, Popconfirm, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import { CloudDownloadOutlined, CloudServerOutlined, EditOutlined, PushpinFilled, PushpinOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { api, ApiError } from "../api/client";
import { apiErrorMessage } from "../api/errorMessage";

const { useBreakpoint } = Grid;

interface BackupRunDto {
  id: number;
  kind: "daily" | "weekly";
  startedAt: string;
  completedAt: string | null;
  status: "running" | "succeeded" | "failed";
  backupReference: string | null;
  includedDocumentCount: number | null;
  error: string | null;
  comment: string | null;
  pinned: boolean;
}

interface OffsiteStatusDto {
  configured: boolean;
  provider: string | null;
  bucket: string | null;
  scheduleTime: string | null;
  scheduleTimezone: string | null;
  keepDaily: number | null;
  keepWeekly: number | null;
  keepMonthly: number | null;
  state: "pending" | "running" | "succeeded" | "warning" | "failed" | null;
  message: string | null;
  messageCode: string | null;
  messageParam: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  snapshotCount: number | null;
  oldestSnapshotAt: string | null;
  newestSnapshotAt: string | null;
  repositorySizeBytes: number | null;
  overdue: boolean;
}

const offsiteStateColor: Record<NonNullable<OffsiteStatusDto["state"]> | "overdue", string> = {
  pending: "default",
  running: "blue",
  succeeded: "green",
  warning: "orange",
  failed: "red",
  overdue: "red",
};

const formatBytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
};

const kindColor: Record<BackupRunDto["kind"], string> = {
  daily: "default",
  weekly: "purple",
};

const statusColor: Record<BackupRunDto["status"], string> = {
  running: "blue",
  succeeded: "green",
  failed: "red",
};

export default function BackupsPage() {
  const { t, i18n } = useTranslation();
  const screens = useBreakpoint();
  const isMobile = !screens.md;
  const [runs, setRuns] = useState<BackupRunDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [permanent, setPermanent] = useState({ count: 0, sizeBytes: 0 });
  const [editing, setEditing] = useState<BackupRunDto | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [offsite, setOffsite] = useState<OffsiteStatusDto | null>(null);

  const load = () => {
    // Off-site status is informational; a failure to load it must not block the page.
    void api
      .get<{ offsite: OffsiteStatusDto }>("/backups/offsite")
      .then((r) => setOffsite(r.offsite))
      .catch(() => setOffsite(null));
    setLoading(true);
    void api
      .get<{ runs: BackupRunDto[]; permanent: { count: number; sizeBytes: number } }>("/backups")
      .then((r) => {
        setRuns(r.runs);
        setPermanent(r.permanent);
      })
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  // A finished backup that only lists document files missing from storage is a warning, not a failure.
  const errorText = (r: BackupRunDto) => {
    const prefix = "Document files missing from storage:";
    if (r.status === "succeeded" && r.error?.startsWith(prefix)) {
      return <Typography.Text type="warning">{t("backups.missingFiles", { ids: r.error.slice(prefix.length).trim() })}</Typography.Text>;
    }
    return <Typography.Text type="danger">{r.error}</Typography.Text>;
  };

  const onRunNow = async () => {
    setRunning(true);
    message.info(t("backups.runStarted"));
    try {
      const res = await api.post<{ missingDocumentIds?: number[] }>("/backups/run");
      const missingIds = res?.missingDocumentIds;
      if (missingIds && missingIds.length > 0) {
        message.warning(t("backups.runWithMissing", { ids: missingIds.map((i) => `#${i}`).join(", ") }), 8);
      } else {
        message.success(t("backups.runSucceeded"));
      }
      load();
    } catch (err) {
      message.error(apiErrorMessage(err, t));
    } finally {
      setRunning(false);
    }
  };

  const openComment = (r: BackupRunDto) => {
    setEditing(r);
    setDraft(r.comment ?? "");
  };

  const saveComment = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      const res = await api.patch<{ id: number; comment: string | null }>(`/backups/${editing.id}/comment`, { comment: draft.trim() || null });
      setRuns((rs) => rs.map((r) => (r.id === res.id ? { ...r, comment: res.comment } : r)));
      setEditing(null);
      message.success(t("backups.commentSaved"));
    } catch (err) {
      message.error(apiErrorMessage(err, t));
    } finally {
      setSaving(false);
    }
  };

  const setPinned = async (r: BackupRunDto, pinned: boolean) => {
    try {
      const res = await api.patch<{ id: number; pinned: boolean; removed: boolean }>(`/backups/${r.id}/pin`, { pinned });
      message.success(t(pinned ? "backups.pinnedDone" : res.removed ? "backups.unpinnedRemoved" : "backups.unpinnedDone"));
      load();
    } catch (err) {
      message.error(apiErrorMessage(err, t));
    }
  };

  const pinButton = (r: BackupRunDto) => {
    if (!r.pinned && !(r.status === "succeeded" && r.backupReference)) return null;
    return (
      <Popconfirm
        title={t(r.pinned ? "backups.unpinTitle" : "backups.pinTitle", { id: r.id })}
        description={t(r.pinned ? "backups.unpinBody" : "backups.pinBody")}
        okText={t("common.confirm")}
        cancelText={t("common.cancel")}
        onConfirm={() => setPinned(r, !r.pinned)}
      >
        <Tooltip title={r.pinned ? t("backups.unpin") : t("backups.pin")}>
          <Button size="small" type={r.pinned ? "primary" : "default"} icon={r.pinned ? <PushpinFilled /> : <PushpinOutlined />} />
        </Tooltip>
      </Popconfirm>
    );
  };

  const permanentTag = (r: BackupRunDto) => (r.pinned ? <Tag color="gold">{t("backups.permanentTag")}</Tag> : null);

  const formatSize = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

  const commentButton = (r: BackupRunDto) => (
    <Tooltip title={r.comment ? t("backups.editComment") : t("backups.addComment")}>
      <Button size="small" icon={<EditOutlined />} onClick={() => openComment(r)} />
    </Tooltip>
  );

  const commentLine = (r: BackupRunDto) => (
    <Typography.Text type="secondary" style={{ whiteSpace: "pre-wrap" }}>
      {r.comment}
    </Typography.Text>
  );

  const download = (id: number) => {
    window.open(`/api/backups/${id}/download`, "_blank");
  };

  const formatDateTime = (iso: string | null) => {
    if (!iso) return "—";
    const locale = i18n.language.startsWith("zh") ? "zh-CN" : "en-US";
    return new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "medium" });
  };

  const downloadButton = (r: BackupRunDto) =>
    r.status === "succeeded" && r.backupReference ? (
      <Tooltip title={t("backups.download")}>
        <Button size="small" icon={<CloudDownloadOutlined />} onClick={() => download(r.id)} />
      </Tooltip>
    ) : (
      <Typography.Text type="secondary">{t("backups.noSnapshot")}</Typography.Text>
    );

  const renderOffsite = () => {
    if (!offsite) return null;
    if (!offsite.configured) {
      return (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={t("backups.offsite.notConfiguredTitle")}
          description={
            <>
              <Typography.Paragraph style={{ marginBottom: 8 }}>{t("backups.offsite.notConfiguredBody")}</Typography.Paragraph>
              <Typography.Text code copyable style={{ wordBreak: "break-all" }}>
                {t("backups.offsite.notConfiguredCommand")}
              </Typography.Text>
            </>
          }
        />
      );
    }
    const stateKey = offsite.overdue ? "overdue" : (offsite.state ?? "pending");
    const range =
      offsite.snapshotCount != null
        ? offsite.oldestSnapshotAt && offsite.newestSnapshotAt
          ? t("backups.offsite.snapshotRange", {
              count: offsite.snapshotCount,
              oldest: formatDateTime(offsite.oldestSnapshotAt),
              newest: formatDateTime(offsite.newestSnapshotAt),
            })
          : String(offsite.snapshotCount)
        : "—";
    // The script reports what happened as a code (so it can be shown in the viewer's language);
    // the English text it also writes is only a fallback for unknown codes / older status files.
    const messageText = () => {
      const known: Record<string, string> = {
        failed_step: `backups.offsite.messages.failedStep.${offsite.messageParam ?? ""}`,
        local_stale: "backups.offsite.messages.localStale",
        waiting_first: "backups.offsite.messages.waitingFirst",
      };
      const key = offsite.messageCode ? known[offsite.messageCode] : undefined;
      if (key) {
        return t(key, { hours: offsite.messageParam ?? "", defaultValue: offsite.message ?? t("backups.offsite.failedAlert") });
      }
      return offsite.message ?? t("backups.offsite.failedAlert");
    };
    const scheduleText = offsite.scheduleTime
      ? t("backups.offsite.scheduleValue", {
          time: offsite.scheduleTime,
          tz: offsite.scheduleTimezone ? t(`backups.offsite.timezones.${offsite.scheduleTimezone}`, { defaultValue: offsite.scheduleTimezone }) : "",
        })
      : "—";
    const retentionText =
      offsite.keepDaily != null && offsite.keepWeekly != null && offsite.keepMonthly != null
        ? t("backups.offsite.retentionValue", { daily: offsite.keepDaily, weekly: offsite.keepWeekly, monthly: offsite.keepMonthly })
        : "—";
    const alerts: { type: "error" | "warning"; text: string }[] = [];
    if (offsite.overdue) alerts.push({ type: "error", text: t("backups.offsite.overdueAlert") });
    if (offsite.state === "failed" || offsite.state === "warning") {
      alerts.push({
        type: offsite.state === "failed" ? "error" : "warning",
        text: messageText(),
      });
    }
    return (
      <Card
        size="small"
        style={{ marginBottom: 24 }}
        title={
          <Space wrap>
            <CloudServerOutlined />
            {t("backups.offsite.title")}
            <Tag color={offsiteStateColor[stateKey]} style={{ marginInlineEnd: 0 }}>
              {t(`backups.offsite.states.${stateKey}`)}
            </Tag>
          </Space>
        }
      >
        {alerts.map((a, i) => (
          <Alert key={i} type={a.type} showIcon message={a.text} style={{ marginBottom: 12 }} />
        ))}
        <Descriptions size="small" column={{ xs: 1, md: 2 }} bordered>
          <Descriptions.Item label={t("backups.offsite.destination")}>
            {[offsite.provider, offsite.bucket].filter(Boolean).join(" · ") || "—"}
          </Descriptions.Item>
          <Descriptions.Item label={t("backups.offsite.schedule")}>{scheduleText}</Descriptions.Item>
          <Descriptions.Item label={t("backups.offsite.lastSuccess")}>
            {offsite.lastSuccessAt ? formatDateTime(offsite.lastSuccessAt) : t("backups.offsite.never")}
          </Descriptions.Item>
          <Descriptions.Item label={t("backups.offsite.lastAttempt")}>
            {offsite.lastAttemptAt ? formatDateTime(offsite.lastAttemptAt) : t("backups.offsite.never")}
          </Descriptions.Item>
          <Descriptions.Item label={t("backups.offsite.snapshots")}>{range}</Descriptions.Item>
          <Descriptions.Item label={t("backups.offsite.storageUsed")}>
            {offsite.repositorySizeBytes != null ? formatBytes(offsite.repositorySizeBytes) : "—"}
          </Descriptions.Item>
          <Descriptions.Item label={t("backups.offsite.retention")} span={2}>
            {retentionText}
          </Descriptions.Item>
        </Descriptions>
        <Typography.Paragraph type="secondary" style={{ margin: "12px 0 0" }}>
          {t("backups.offsite.note")}
        </Typography.Paragraph>
      </Card>
    );
  };

  return (
    <div>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t("backups.title")}
        </Typography.Title>
        <Button type="primary" icon={<ThunderboltOutlined />} loading={running} onClick={onRunNow}>
          {t("backups.runNow")}
        </Button>
      </Space>

      {renderOffsite()}

      <Typography.Title level={5} style={{ marginTop: 0 }}>
        {t("backups.offsite.localTitle")}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        {t("backups.retentionNote")}
      </Typography.Paragraph>
      {permanent.count > 0 && (
        <Typography.Paragraph style={{ marginBottom: 16 }}>
          <Tag color="gold">{t("backups.permanentTag")}</Tag>
          {t("backups.permanentSummary", { count: permanent.count, size: formatSize(permanent.sizeBytes) })}
        </Typography.Paragraph>
      )}

      {isMobile ? (
        <List
          loading={loading}
          dataSource={runs}
          style={{ marginBottom: 24 }}
          renderItem={(r) => (
            <Card style={{ marginBottom: 12 }}>
              <Space style={{ width: "100%", justifyContent: "space-between" }} align="start">
                <div>
                  <Typography.Text strong>#{r.id}</Typography.Text> <Tag color={kindColor[r.kind]}>{t(`backups.kinds.${r.kind}`)}</Tag>{" "}
                  <Tag color={statusColor[r.status]}>{t(`backups.${r.status}`)}</Tag>
                  {permanentTag(r)}
                  <br />
                  <Typography.Text type="secondary">
                    {t("backups.startedAt")}: {formatDateTime(r.startedAt)}
                  </Typography.Text>
                  <br />
                  <Typography.Text type="secondary">
                    {t("backups.completedAt")}: {formatDateTime(r.completedAt)}
                  </Typography.Text>
                  <br />
                  <Typography.Text type="secondary">
                    {t("backups.documentCount")}: {r.includedDocumentCount ?? "—"}
                  </Typography.Text>
                  {r.error && (
                    <>
                      <br />
                      {errorText(r)}
                    </>
                  )}
                  {r.comment && (
                    <>
                      <br />
                      {commentLine(r)}
                    </>
                  )}
                </div>
                <Space>
                  {pinButton(r)}
                  {commentButton(r)}
                  {downloadButton(r)}
                </Space>
              </Space>
            </Card>
          )}
        />
      ) : (
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={runs}
          style={{ marginBottom: 24 }}
          expandable={{
            // A run's comment sits on a second line under the row; rows without one stay single-line.
            expandedRowKeys: runs.filter((r) => r.comment).map((r) => r.id),
            rowExpandable: (r) => !!r.comment,
            expandedRowRender: (r) => commentLine(r),
            expandIcon: () => null,
            columnWidth: 0,
          }}
          columns={[
            { title: t("backups.id"), dataIndex: "id", width: 60 },
            {
              title: t("backups.kind"),
              dataIndex: "kind",
              width: 170,
              render: (k: BackupRunDto["kind"], r: BackupRunDto) => (
                <>
                  <Tag color={kindColor[k]}>{t(`backups.kinds.${k}`)}</Tag>
                  {permanentTag(r)}
                </>
              ),
            },
            { title: t("backups.startedAt"), dataIndex: "startedAt", width: 150, render: (v: string) => formatDateTime(v) },
            { title: t("backups.completedAt"), dataIndex: "completedAt", width: 150, render: (v: string | null) => formatDateTime(v) },
            {
              title: t("backups.status"),
              dataIndex: "status",
              width: 90,
              render: (s: BackupRunDto["status"]) => <Tag color={statusColor[s]}>{t(`backups.${s}`)}</Tag>,
            },
            { title: t("backups.documentCount"), dataIndex: "includedDocumentCount", width: 90, render: (v: number | null) => v ?? "—" },
            {
              title: t("backups.error"),
              dataIndex: "error",
              render: (_: string | null, r: BackupRunDto) => (r.error ? <div style={{ minWidth: 90, wordBreak: "break-all" }}>{errorText(r)}</div> : null),
            },
            {
              title: t("common.actions"),
              key: "actions",
              width: 150,
              render: (_: unknown, r: BackupRunDto) => (
                <Space>
                  {pinButton(r)}
                  {commentButton(r)}
                  {downloadButton(r)}
                </Space>
              ),
            },
          ]}
        />
      )}

      <Modal
        open={!!editing}
        title={editing ? t("backups.commentTitle", { id: editing.id }) : ""}
        okText={t("common.save")}
        confirmLoading={saving}
        onOk={saveComment}
        onCancel={() => setEditing(null)}
        destroyOnClose
      >
        <Input.TextArea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} autoSize={{ minRows: 3, maxRows: 8 }} placeholder={t("backups.commentPlaceholder")} />
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          {t("backups.commentHint")}
        </Typography.Paragraph>
      </Modal>

      <Alert
        type="info"
        showIcon
        message={t("backups.restoreTitle")}
        description={
          <>
            <Typography.Paragraph style={{ marginBottom: 8 }}>{t("backups.restoreBody")}</Typography.Paragraph>
            <Typography.Paragraph style={{ marginBottom: 8 }}>
              <Typography.Text code>{t("backups.restoreCommand")}</Typography.Text>
            </Typography.Paragraph>
            <Typography.Paragraph style={{ marginBottom: 0 }} type="secondary">
              {t("backups.restoreNote")}
            </Typography.Paragraph>
          </>
        }
      />
    </div>
  );
}
