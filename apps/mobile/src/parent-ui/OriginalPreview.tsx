import { useEffect, useState } from 'react';
import { Image, AppState } from 'react-native';
import Device, { type RenderedPage } from '../../modules/schoolflow-device';
import { Button, P } from './controls';
export function OriginalPreview({ id, page = 1 }: { id: string; page?: number }) {
  const [active,setActive]=useState(true);
  useEffect(()=>{const sub=AppState.addEventListener('change',next=>setActive(next==='active'));return()=>sub.remove();},[]);
  const [visible, setVisible] = useState(false), [preview, setPreview] = useState<RenderedPage | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => { let disposed = false; let current: RenderedPage | null = null; if (visible&&active) void Device.renderPage(id, page, { rotation: 0 }).then(value => { current = value; if (disposed) void Device.releasePreview(value.previewId).catch(() => { }); else setPreview(value); }).catch(() => { if (!disposed) setFailed(true); }); return () => { disposed = true; if (current) void Device.releasePreview(current.previewId).catch(() => { }); setPreview(null); }; }, [id, page, visible, active]);
  return <><Button secondary title={visible ? '原本の画像を閉じる' : `${page}ページの原本を見る`} onPress={() => { setFailed(false); setVisible(!visible); }} />{visible && preview && <Image accessibilityLabel="原本の画像" source={{ uri: preview.uri }} style={{ width: '100%', height: 480, resizeMode: 'contain' }} />}{visible && failed && <P>原本を表示できませんでした。保存領域をご確認ください。</P>}</>;
}
