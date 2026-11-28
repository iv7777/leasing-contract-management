import { useEffect, useState } from "react";
import { Alert, Button, Card, Descriptions, Grid, List, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import { CloudDownloadOutlined, CloudServerOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { api, ApiError } from "../api/client";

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
}

interface OffsiteStatusDto {
  configured: boolean;
  provider: string | null;
  bucket: string | null;
  schedule: string | null;
  retention: string | null;
  state: "pending" | "running" | "succeeded" | "warning" | "failed" | null;
  message: string | null;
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
  const [offsite, setOffsite] = useState<OffsiteStatusDto | null>(null);

  const load = () => {
    // Off-site status is informational; a failure to load it must not block the page.
    void api
      .get<{ offsite: OffsiteStatusDto }>("/backups/offsite")
      .then((r) => setOffsite(r.offsite))
      .catch(() => setOffsite(null));
    setLoading(true);
    void api
      .get<{ runs: BackupRunDto[] }>("/backups")
      .then((r) => setRuns(r.runs))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const onRunNow = async () => {
    setRunning(true);
    message.info(t("backups.runStarted"));
    try {
      await api.post("/backups/run");
      message.success(t("backups.runSucceeded"));
      load();
    } catch (err) {
      message.error(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setRunning(false);
    }
  };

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
    const alerts: { type: "error" | "warning"; text: string }[] = [];
    if (offsite.overdue) alerts.push({ type: "error", text: t("backups.offsite.overdueAlert") });
    if (offsite.state === "failed" || offsite.state === "warning") {
      alerts.push({
        type: offsite.state === "failed" ? "error" : "warning",
        text: offsite.message ?? t("backups.offsite.failedAlert"),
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
          <Descriptions.Item label={t("backups.offsite.schedule")}>{offsite.schedule ?? "—"}</Descriptions.Item>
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
            {offsite.retention ?? "—"}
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
                      <Typography.Text type="danger">{r.error}</Typography.Text>
                    </>
                  )}
                </div>
                {downloadButton(r)}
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
          columns={[
            { title: t("backups.id"), dataIndex: "id", width: 60 },
            {
              title: t("backups.kind"),
              dataIndex: "kind",
              width: 90,
              render: (k: BackupRunDto["kind"]) => <Tag color={kindColor[k]}>{t(`backups.kinds.${k}`)}</Tag>,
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
              render: (v: string | null) => (v ? <div style={{ minWidth: 90, wordBreak: "break-all" }}><Typography.Text type="danger">{v}</Typography.Text></div> : null),
            },
            {
              title: t("common.actions"),
              key: "actions",
              width: 70,
              render: (_: unknown, r: BackupRunDto) => downloadButton(r),
            },
          ]}
        />
      )}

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
