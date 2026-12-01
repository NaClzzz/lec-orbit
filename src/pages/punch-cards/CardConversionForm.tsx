import { useState } from 'react';
import { Button, Message, Select, Switch } from '@lec-space/liquidglass';
import { Coins } from 'lucide-react';
import type { CardCollectionItem, CardConversionAction, CardConversionRule } from '@shared/punch';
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
  const [boost, setBoost] = useState(false);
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
  const insufficientBalance = balance < rule.boostCost;
  const canSubmit = !starved && (!fuse || materials.some((item) => item.value === secondCardId)) &&
    (!boost || !insufficientBalance);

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
          <dd>{boost ? rule.boostedRate : rule.baseRate}%</dd>
        </div>
      </dl>

      <label className={styles.conversionBoost}>
        <Coins size={17} aria-hidden="true" />
        <span>
          <strong>乐币加成</strong>
          <small>{rule.boostCost} 乐币 · 成功率提升至 {rule.boostedRate}%</small>
        </span>
        <Switch
          checked={boost}
          onCheckedChange={setBoost}
          disabled={busy || (insufficientBalance && !boost)}
        />
      </label>
      <p className={styles.conversionNote}>
        {fuse ? '失败时随机保留一张材料，消耗另一张。' : '失败时保留原卡。'}
        {boost ? '完成判定后，无论成功或失败都会扣除加成费用。' : '本次免费。'}
      </p>
      {insufficientBalance && (
        <Message tone="info">可用乐币 {balance}，加成需要 {rule.boostCost} 乐币。</Message>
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
            boost,
          })}
        >
          {`确认${label}${boost ? ` · ${rule.boostCost} 乐币` : ''}`}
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
