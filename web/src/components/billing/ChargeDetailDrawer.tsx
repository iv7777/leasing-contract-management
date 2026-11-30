import { useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Descriptions, Drawer, Space, Spin, Table, Tag, Typography } from "antd";
import { PrinterOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { TFunction } from "i18next";
import { api } from "../../api/client";
import { apiErrorMessage } from "../../api/errorMessage";
import { camel, paymentMethodLabel, periodLabel, streamName, systemReasonLabel, yuan } from "./format";
import { MeterPhotoCell } from "./MeterPhoto";
import { esc, printHtml } from "./print";

interface Subperiod {
  start: string;
  end: string;
  calculationMethod: string;
  rateBasis: string;
  baseRate: string;
  effectiveRate: string;
  areaSqm: string | null;
  daysInSubperiod: number;
  daysInMonth: number;
  monthlyEquivalent: string;
  proratedAmount: string;
  concessionDiscountPercentage: string | null;
  concessionReason: string | null;
  amountAfterConcession: string;
  quantity?: string;
  unit?: string | null;
}
interface Detail {
  charge: {
    id: number | null;
    contractId: number;
    contractRef: string | null;
    tenantName?: string | null;
    units?: string[];
    contractStatus: string | null;
    feeType: string;
    itemName: string;
    serviceStart: string;
    serviceEnd: string;
    dueDate: string;
    amountFen: number;
    status: "posted" | "voided" | "projected";
    createdAt: string | null;
    voidedAt: string | null;
    voidedBy: string | null;
    voidReason: string | null;
    broughtForward: boolean;
  };
  snapshot: { subperiods?: Subperiod[]; totalBeforeRounding?: string; kind?: string; reason?: string } | null;
  balance: null | { balanceFen: number; allocatedFen: number; adjustedFen: number; isOverdue: boolean; daysOverdue: number; latePenaltyFen: number };
  payments: { id: number; receiptId: number; amountFen: number; reversal: boolean; receivedDate: string | null; paymentMethod: string | null }[];
  adjustments: { id: number; amountFen: number; reason: string; createdAt: string; by: string | null }[];
  reading: { id: number; quantity: string; unit: string; amountFen: number | null; itemName: string | null; itemFeeType: string | null; photoDocumentId: number | null; photoMissing: boolean } | null;
}

/** "10008.8000" -> "10008.8". */
const num = (v: string | undefined) => (v === undefined ? "?" : String(Number(v)));
const money = (v: string) => `¥${Number(v).toFixed(2)}`;

/** One line of words for how a part of the period was priced. */
function rateLine(t: TFunction, s: Subperiod): string {
  const basis = t(`contracts.${camel(s.rateBasis)}`);
  switch (s.calculationMethod) {
    case "per_sqm":
      return t("chargeDetail.perSqm", { area: s.areaSqm ?? "?", rate: money(s.effectiveRate) });
    case "percentage_escalation":
      return t("chargeDetail.escalated", { base: money(s.baseRate), rate: money(s.effectiveRate), basis });
    case "metered":
      return t("chargeDetail.metered", { quantity: num(s.quantity), unit: s.unit ?? "", price: money(s.effectiveRate) });
    case "metered_amount":
      return t("chargeDetail.meteredAmount", { quantity: num(s.quantity), unit: s.unit ?? "", price: Number(s.effectiveRate).toFixed(4) });
    case "usage_fee_per_unit":
      return t("chargeDetail.feePerUnit", { quantity: num(s.quantity), unit: s.unit ?? "", price: money(s.baseRate) });
    case "usage_fee_percent":
      return t("chargeDetail.feePercent", { pct: s.baseRate });
    default:
      return `${money(s.baseRate)} ${basis}`;
  }
}

/** Side panel with everything about one bill: how it was worked out, what was paid on it, the reading behind it. */
export default function ChargeDetailDrawer({
  chargeId,
  projected = null,
  onClose,
  onVoid,
}: {
  chargeId: number | null;
  /** A bill not made yet: opens its preview instead of a real bill. */
  projected?: { contractId: number; pricingStreamId: number; serviceStart: string; serviceEnd: string } | null;
  onClose: () => void;
  /** Offered to Admins on a bill that can still be voided. */
  onVoid?: (chargeId: number) => void;
}) {
  const { t } = useTranslation();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    const url = chargeId !== null ? `/charges/${chargeId}` : projected ? `/contracts/${projected.contractId}/billing/projected?${new URLSearchParams({ pricingStreamId: String(projected.pricingStreamId), serviceStart: projected.serviceStart, serviceEnd: projected.serviceEnd })}` : null;
    if (!url) return;
    api
      .get<Detail>(url)
      .then(setData)
      .catch((err) => setError(apiErrorMessage(err, t)));
  }, [chargeId, projected?.contractId, projected?.pricingStreamId, projected?.serviceStart, projected?.serviceEnd, t]);

  const c = data?.charge;
  const item = c ? streamName(t, c.itemName, c.feeType) : "";
  const netPaid = data ? data.payments.reduce((s, p) => s + p.amountFen, 0) : 0;
  const canVoid = !!(onVoid && c && c.id !== null && c.status === "posted" && netPaid === 0 && (data?.adjustments.length ?? 0) === 0);

  const statusTag = () => {
    if (!data || !c) return null;
    if (c.status === "voided") return <Tag>{t("billing.void.voided")}</Tag>;
    if (c.status === "projected" || !data.balance) return <Tag>{t("chargeDetail.notBilledTitle")}</Tag>;
    if (data.balance.balanceFen === 0) return <Tag color="green">{t("chargeDetail.paid")}</Tag>;
    if (data.balance.isOverdue) return <Tag color="red">{t("contracts.overdueDays", { days: data.balance.daysOverdue })}</Tag>;
    return <Tag color="orange">{data.balance.allocatedFen > 0 ? t("chargeDetail.partPaid") : t("chargeDetail.unpaid")}</Tag>;
  };

  const print = () => {
    if (!data || !c) return;
    const rows = (data.snapshot?.subperiods ?? []).map((s) => `<tr><td>${esc(`${s.start} → ${s.end}`)}</td><td>${esc(rateLine(t, s))}</td><td class="r">${esc(money(s.amountAfterConcession))}</td></tr>`).join("");
    const pays = data.payments.map((p) => `<tr><td>${esc(p.receivedDate ?? "")}</td><td>${esc(p.paymentMethod ? paymentMethodLabel(t, p.paymentMethod) : "")}</td><td class="r">${esc(yuan(p.amountFen))}</td></tr>`).join("");
    printHtml(
      [c.tenantName, c.contractRef, item].filter(Boolean).join(" · "),
      `<h1>${esc([c.tenantName, c.contractRef, item, periodLabel(c.serviceStart, c.serviceEnd)].filter(Boolean).join(" · "))}</h1>
<table>${c.tenantName ? `<tr><th>${esc(t("statement.tenant"))}</th><td>${esc(c.tenantName)}</td><th>${esc(t("statement.units"))}</th><td>${esc((c.units ?? []).join(", "))}</td></tr>` : ""}<tr><th>${esc(t("contracts.dueDate"))}</th><td>${esc(c.dueDate)}</td><th>${esc(t("contracts.amount"))}</th><td class="r">${esc(yuan(c.amountFen))}</td></tr>
${data.balance ? `<tr><th>${esc(t("chargeDetail.paidSoFar"))}</th><td class="r">${esc(yuan(netPaid))}</td><th>${esc(t("contracts.balance"))}</th><td class="r">${esc(yuan(data.balance.balanceFen))}</td></tr>` : ""}</table>
${rows ? `<h2>${esc(t("chargeDetail.how"))}</h2><table>${rows}</table>` : ""}
${data.reading ? `<p>${esc(t("chargeDetail.reading"))}: ${esc(`${data.reading.quantity} ${data.reading.unit}${data.reading.amountFen != null ? ` · ${yuan(data.reading.amountFen)}` : ""}`)}</p>` : ""}
${pays ? `<h2>${esc(t("chargeDetail.payments"))}</h2><table>${pays}</table>` : ""}`,
    );
  };

  let body: ReactNode = <Spin />;
  if (error) body = <Alert type="error" showIcon message={error} />;
  else if (data && c) {
    body = (
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Space wrap>
          {statusTag()}
          {c.broughtForward && <Tag color="blue">{t("openingBalance.broughtForward")}</Tag>}
        </Space>
        {c.status === "voided" && (
          <Alert type="warning" showIcon message={t("chargeDetail.voidedBy", { who: c.voidedBy ?? "—", when: (c.voidedAt ?? "").slice(0, 10) })} description={systemReasonLabel(t, c.voidReason) || undefined} />
        )}
        {data.snapshot?.kind === "one_off" && <Alert type="info" showIcon message={t("contracts.oneOff")} description={data.snapshot.reason} />}
        {c.status === "projected" && <Alert type="info" showIcon message={t("chargeDetail.notBilledTitle")} description={t("chargeDetail.notBilledNote")} />}
        {c.broughtForward && <Alert type="info" showIcon message={t("chargeDetail.broughtForwardNote", { date: c.serviceStart })} />}
        <Descriptions className="detail-desc" bordered size="small" column={1}>
          <Descriptions.Item label={t("audit.fields.contract")}>
            <Link to={`/contracts/${c.contractId}`}>{c.contractRef}</Link>
          </Descriptions.Item>
          {c.tenantName && <Descriptions.Item label={t("statement.tenant")}>{c.tenantName}</Descriptions.Item>}
          {c.units && c.units.length > 0 && <Descriptions.Item label={t("statement.units")}>{c.units.map((u) => <div key={u}>{u}</div>)}</Descriptions.Item>}
          <Descriptions.Item label={t("contracts.fee")}>{item}</Descriptions.Item>
          <Descriptions.Item label={t("contracts.serviceStart")}>{c.serviceStart}</Descriptions.Item>
          <Descriptions.Item label={t("contracts.serviceEnd")}>{c.serviceEnd}</Descriptions.Item>
          <Descriptions.Item label={t("contracts.dueDate")}>{c.dueDate}</Descriptions.Item>
          <Descriptions.Item label={t("contracts.amount")}>
            <Typography.Text strong>{yuan(c.amountFen)}</Typography.Text>
          </Descriptions.Item>
          {c.status === "posted" && data.balance && (
            <>
              <Descriptions.Item label={t("chargeDetail.paidSoFar")}>{yuan(netPaid)}</Descriptions.Item>
              {data.balance.adjustedFen !== 0 && <Descriptions.Item label={t("contracts.adjustments")}>{yuan(data.balance.adjustedFen)}</Descriptions.Item>}
              <Descriptions.Item label={t("contracts.balance")}>
                <Typography.Text strong type={data.balance.balanceFen > 0 ? "danger" : undefined}>
                  {yuan(data.balance.balanceFen)}
                </Typography.Text>
              </Descriptions.Item>
              {data.balance.latePenaltyFen > 0 && <Descriptions.Item label={t("chargeDetail.lateFee")}>{yuan(data.balance.latePenaltyFen)}</Descriptions.Item>}
            </>
          )}
          {c.createdAt && <Descriptions.Item label={t("chargeDetail.created")}>{c.createdAt.slice(0, 10)}</Descriptions.Item>}
        </Descriptions>

        {!c.broughtForward && data.snapshot?.subperiods && data.snapshot.subperiods.length > 0 && (
          <div>
            <Typography.Title level={5}>{t("chargeDetail.how")}</Typography.Title>
            <Table
              size="small"
              rowKey={(s: Subperiod) => `${s.start}-${s.end}-${s.calculationMethod}`}
              pagination={false}
              dataSource={data.snapshot.subperiods}
              scroll={{ x: true }}
              columns={[
                { title: t("chargeDetail.part"), render: (_: unknown, s: Subperiod) => (s.start === s.end ? s.start : `${s.start.slice(5)} → ${s.end.slice(5)}`) },
                {
                  title: t("chargeDetail.calculation"),
                  render: (_: unknown, s: Subperiod) => (
                    <div>
                      <div>
                        {t(`contracts.${camel(s.calculationMethod)}`)}: {rateLine(t, s)}
                      </div>
                      {s.daysInSubperiod !== s.daysInMonth && s.calculationMethod !== "metered" && s.calculationMethod !== "metered_amount" && (
                        <div>{t("chargeDetail.prorated", { days: s.daysInSubperiod, month: s.daysInMonth, monthly: money(s.monthlyEquivalent), part: money(s.proratedAmount) })}</div>
                      )}
                      {s.concessionDiscountPercentage && (
                        <div>
                          {t("chargeDetail.discount", { pct: s.concessionDiscountPercentage })}
                          {s.concessionReason ? ` (${s.concessionReason})` : ""}
                        </div>
                      )}
                    </div>
                  ),
                },
                { title: t("contracts.amount"), align: "right" as const, render: (_: unknown, s: Subperiod) => money(s.amountAfterConcession) },
              ]}
            />
            {data.snapshot.totalBeforeRounding && (
              <Typography.Text type="secondary">
                {t("chargeDetail.rounding", { before: money(data.snapshot.totalBeforeRounding), billed: yuan(c.amountFen) })}
              </Typography.Text>
            )}
          </div>
        )}

        {data.reading && (
          <Descriptions className="detail-desc" bordered size="small" column={1} title={t("chargeDetail.reading")}>
            <Descriptions.Item label={data.reading.itemName ? streamName(t, data.reading.itemName, data.reading.itemFeeType ?? "") : item}>
              {data.reading.quantity} {data.reading.unit}
              {data.reading.amountFen != null ? ` · ${yuan(data.reading.amountFen)}` : ""}
            </Descriptions.Item>
            {data.reading.photoDocumentId && (
              <Descriptions.Item label={t("contracts.photo")}>
                <MeterPhotoCell entryId={data.reading.id} documentId={data.reading.photoDocumentId} missing={data.reading.photoMissing} canEdit={false} onChanged={() => undefined} />
              </Descriptions.Item>
            )}
          </Descriptions>
        )}

        {data.payments.length > 0 && (
          <div>
            <Typography.Title level={5}>{t("chargeDetail.payments")}</Typography.Title>
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={data.payments}
              columns={[
                { title: t("contracts.receivedDate"), dataIndex: "receivedDate" },
                { title: t("contracts.paymentMethod"), dataIndex: "paymentMethod", render: (v: string | null) => (v ? paymentMethodLabel(t, v) : "") },
                {
                  title: t("contracts.amount"),
                  dataIndex: "amountFen",
                  align: "right" as const,
                  render: (v: number) => <Typography.Text type={v < 0 ? "danger" : undefined}>{v < 0 ? `${yuan(v)} (${t("chargeDetail.reversed")})` : yuan(v)}</Typography.Text>,
                },
              ]}
            />
          </div>
        )}

        {data.adjustments.length > 0 && (
          <div>
            <Typography.Title level={5}>{t("contracts.adjustments")}</Typography.Title>
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={data.adjustments}
              columns={[
                { title: t("chargeDetail.created"), dataIndex: "createdAt", render: (v: string) => v.slice(0, 10) },
                { title: t("chargeDetail.reason"), dataIndex: "reason" },
                { title: t("contracts.amount"), dataIndex: "amountFen", align: "right" as const, render: (v: number) => yuan(v) },
              ]}
            />
          </div>
        )}
      </Space>
    );
  }

  return (
    <Drawer
      open={chargeId !== null || projected !== null}
      onClose={onClose}
      width={Math.min(580, typeof window === "undefined" ? 580 : window.innerWidth)}
      title={c ? `${item} · ${periodLabel(c.serviceStart, c.serviceEnd)}` : t("chargeDetail.title")}
      extra={
        <Space>
          <Button icon={<PrinterOutlined />} onClick={print} disabled={!data}>
            {t("chargeDetail.print")}
          </Button>
          {canVoid && (
            <Button danger onClick={() => onVoid!(c!.id!)}>
              {t("billing.void.button")}
            </Button>
          )}
        </Space>
      }
      destroyOnClose
    >
      {body}
    </Drawer>
  );
}
