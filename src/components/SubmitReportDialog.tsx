import { Field, FieldLabel } from '@lec-space/ui/field';
import { Callout } from '@lec-space/ui/callout';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Textarea } from '@lec-space/ui/input';
import { validateFeedbackImages } from '@shared/punchAdminPhase2';
import { punchApi } from '@/services/punchApi';
import { useAdminAction } from '@/pages/captain-admin/adminPanelShared';
import styles from '@/components/AdminSurface.module.css';

export function SubmitReportDialog() {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" onClick={() => setOpen(true)}>问题反馈</Button>
    {open && <ReportForm onClose={() => setOpen(false)} />}
  </>;
}

function ReportForm({ onClose }: { onClose: () => void }) {
  const [description, setDescription] = useState('');
  const [images, setImages] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRef<string | undefined>(undefined);
  const action = useAdminAction();
  useEffect(() => {
    const urls = images.map((image) => URL.createObjectURL(image));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [images]);
  return <OrbitModalDialog open title="问题反馈" dismissible={!action.busy} onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<>
      <Button disabled={action.busy} onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={!description.trim() || action.busy} aria-busy={action.busy} onClick={() => void action.run(async () => {
        requestKey.current ??= crypto.randomUUID();
        await punchApi.submitPunchReport({ description, images, requestKey: requestKey.current });
        onClose();
      }, '提交反馈失败', '反馈已送达队长')}>提交反馈</Button>
    </>}>
    <div className={styles.adminStack}>
      {error && <Callout tone="danger">{error}</Callout>}
      <Field><FieldLabel>反馈正文</FieldLabel><Textarea aria-label="反馈正文" rows={5} maxLength={2000} disabled={action.busy} value={description}
        onValueChange={(value) => { requestKey.current = undefined; setDescription(value); }} /></Field>
      <label>添加图片（最多 3 张，每张不超过 3 MB）
        <input type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={action.busy || images.length >= 3}
          onChange={(event) => {
            const next = [...images, ...Array.from(event.currentTarget.files ?? [])];
            event.currentTarget.value = '';
            const error = validateFeedbackImages(next);
            setError(error ?? null);
            if (error) return;
            requestKey.current = undefined;
            setImages(next);
          }} />
      </label>
      <div className={styles.phase2Images}>{previews.map((url, index) => <div key={url}>
        <img className={styles.phase2ThumbnailImage} src={url} alt={images[index]?.name || '反馈图片'} />
        <Button size="sm" disabled={action.busy} onClick={() => {
          requestKey.current = undefined;
          setImages(images.filter((_, i) => i !== index));
        }}>移除</Button>
      </div>)}</div>
    </div>
  </OrbitModalDialog>;
}
