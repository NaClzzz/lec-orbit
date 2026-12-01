import { useState } from 'react';
import { Button, Message, Select } from '@lec-space/liquidglass';
import { Coins } from 'lucide-react';
import type {
  CardCollectionItem,
  CardConversionAction,
  CardConversionBoostTier,
  CardConversionRule,
} from '@shared/punch';
import type { CardConversionDraft } from './useCardConversion';
import styles from './PunchCards.module.css';

interface CardConversionFormProps {
  mode: CardConversionAction;
  card: CardCollectionItem;
  rule: CardConversionRule;
  collection: CardCollectionItem[];
  balance: number;
  starved: boolean;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (input: CardConversionDraft) => void;
}

const TIER_LABELS: Record<CardConversionBoostTier, string> = {
  0: '免费',
  1: '一档',
  2: '二档',
  3: '三档',
};

export function CardConversionForm({
  mode,
  card,
  rule,
  collection,
  balance,
  starved,
  busy,
  error,
  onClose,
  onSubmit,
}: CardConversionFormProps) {
  const [secondCardId, setSecondCardId] = useState('');
  const [boostTier, setBoostTier] = useState<CardConversionBoostTier>(0);
  const fuse = mode === 'fuse';
  const label = fuse ? '融卡' : '拆卡';
  const materials = fuse
    ? collection
        .filter((item) => item.rarity === card.rarity && item.quantity > Number(item.id === card.id))
        .map((item) => ({
          value: item.id,
          label: `${item.name} ×${item.quantity - Number(item.id === card.id)}`,
        }))
    : [];

  const paidTiers = rule.boostTiers?.length
    ? rule.boostTiers
    : [{ tier: 1 as const, cost: rule.boostCost, rate: rule.boostedRate }];
  const tierOptions: Array<{ tier: CardConversionBoostTier; cost: number; rate: number }> = [
    { tier: 0, cost: 0, rate: rule.baseRate },
    ...paidTiers,
  ];
  const activeOption = tierOptions.find((item) => item.tier === boostTier) ?? tierOptions[0];
  const selectedCost = activeOption.cost;
  const selectedRate = activeOption.rate;
  const insufficientBalance = selectedCost > 0 && balance < selectedCost;
  const canSubmit = !starved && (!fuse || materials.some((item) => item.value === secondCardId)) &&
    !insufficientBalance;

  return (
    <div className={styles.conversionForm}>
      {fuse && (
        <div className={styles.selectField}>
          <label htmlFor="conversion-material">第二张材料</label>
          <Select
            id="conversion-material"
            value={secondCardId}
            placeholder={materials.length ? '选择同品质卡牌' : '还缺一张同品质卡牌'}
            options={materials}
            disabled={busy || materials.length === 0}
            onValueChange={setSecondCardId}
          />
        </div>
      )}

      <dl className={styles.conversionSummary}>
        <div>
          <dt>成功产物</dt>
          <dd><span className={`${styles.rarityChip} ${styles[`rarityChip${rule.outputRarity}`]}`}>{rule.outputRarity}</span> 随机 {fuse ? 1 : 2} 张</dd>
        </div>
        <div>
          <dt>本次成功率</dt>
          <dd>{selectedRate}%</dd>
        </div>
      </dl>

      <div className={styles.conversionTierSection}>
        <div className={styles.conversionTierHeader}>
          <Coins size={16} aria-hidden="true" />
          <strong>乐币加成档位</strong>
          <small>可用 {balance} 乐币</small>
        </div>
        <div className={styles.conversionTierGrid} role="radiogroup" aria-label="乐币加成档位">
          {tierOptions.map((option) => {
            const selected = option.tier === activeOption.tier;
            const unaffordable = option.cost > 0 && balance < option.cost;
            return (
              <button
                key={option.tier}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`${styles.conversionTierBtn} ${selected ? styles.conversionTierBtnActive : ''}`}
                disabled={busy || (unaffordable && !selected)}
                onClick={() => setBoostTier(option.tier)}
              >
                <span className={styles.conversionTierName}>{TIER_LABELS[option.tier]}</span>
                <strong className={styles.conversionTierRate}>{option.rate}%</strong>
                <small className={styles.conversionTierCost}>
                  {option.cost === 0 ? '免费' : `${option.cost} 乐币`}
                </small>
              </button>
            );
          })}
        </div>
      </div>

      <p className={styles.conversionNote}>
        {fuse ? '失败时随机保留一张材料，消耗另一张。' : '失败时保留原卡。'}
        {selectedCost > 0 ? '完成判定后，无论成功或失败都会扣除所选档位加成费用。' : '本次免费。'}
      </p>
      {insufficientBalance && (
        <Message tone="info">可用乐币 {balance}，{TIER_LABELS[activeOption.tier]}加成需要 {selectedCost} 乐币。</Message>
      )}
      {starved && <Message tone="info">兵粮寸断期间无法融卡或拆卡。</Message>}
      {error && <Message tone="error">{error}</Message>}

      <div className={styles.detailFooter}>
        <Button variant="glass" size="small" disabled={busy} onClick={onClose}>关闭</Button>
        <Button
          variant="filled"
          size="small"
          loading={busy}
          disabled={!canSubmit}
          onClick={() => onSubmit({
            action: mode,
            cardId: card.id,
            ...(fuse ? { secondCardId } : {}),
            boost: activeOption.tier > 0,
            boostTier: activeOption.tier,
          })}
        >
          {`确认${label}${selectedCost > 0 ? ` · ${selectedCost} 乐币` : ''}`}
        </Button>
      </div>
    </div>
  );
}

interface CardConversionPendingProps {
  label: string;
  busy: boolean;
  missing: boolean;
  expired: boolean;
  error: string;
  onCheck: () => void;
  onRetry: () => void;
  onAbandon: () => void;
}

export function CardConversionPending({
  label, busy, missing, expired, error, onCheck, onRetry, onAbandon,
}: CardConversionPendingProps) {
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  return (
    <div className={styles.conversionForm}>
      <Message tone="info">
        {label}待确认。关闭弹窗、刷新页面或重启应用后仍会保留。请先确认这笔操作，再发起新的融卡或拆卡。
        {missing && (expired
          ? ' 已超过 24 小时的重试期限。仍可查询原回执，或放弃待确认记录。'
          : ' 暂无回执，可以使用原编号重试结算。')}
      </Message>
      {error && <Message tone="error">{error}</Message>}
      {missing && confirmAbandon ? (
        <>
          <Message tone="info">原请求仍可能在处理。放弃只会清除本地待确认记录，原请求若已进入结算仍可能扣卡或扣费。</Message>
          <div className={styles.conversionRecoveryActions}>
            <Button variant="glass" size="small" onClick={() => setConfirmAbandon(false)}>返回</Button>
            <Button variant="filled" size="small" disabled={busy} onClick={onAbandon}>确认放弃待确认记录</Button>
          </div>
        </>
      ) : (
        <div className={styles.conversionRecoveryActions}>
          <Button variant="glass" size="small" loading={busy} onClick={onCheck}>查询结果</Button>
          {missing && (
            <>
              {!expired && <Button variant="filled" size="small" disabled={busy} onClick={onRetry}>重试结算</Button>}
              <Button variant="glass" size="small" disabled={busy} onClick={() => setConfirmAbandon(true)}>放弃待确认记录</Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
