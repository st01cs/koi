import { useState } from 'react'
const errors: Record<string, [string, string]> = {
  https: ['请先填写 HTTPS 服务地址。', 'Enter an HTTPS service URL first.'],
  invalidCA: [
    '请选择单个有效的 PEM 根 CA 证书（不含私钥，最大 16 KB）。',
    'Select one valid PEM root CA without a private key (16 KB max).',
  ],
  changed: ['配置已变更，请重新核对。', 'Configuration changed. Review it again.'],
  untrusted: [
    '无法验证服务证书。请在下方导入该服务的根 CA，并检查服务端证书链。',
    'Untrusted certificate. Import the service root CA below and check the server chain.',
  ],
  hostname: ['证书与服务地址不匹配。', 'Certificate does not match the host.'],
  validity: [
    '证书已过期或尚未生效。请检查证书和系统时间。',
    'Certificate expired or not yet valid. Check the system clock.',
  ],
  network: ['无法连接服务。请检查地址、端口和网络。', 'Cannot reach service. Check address, port and network.'],
  denied: [
    '配对被拒绝。请检查引用是否匹配、已过期或已被撤销。',
    'Pairing denied. Check for an incorrect, expired or revoked reference.',
  ],
  expired: ['配对已过期，请重新开始。', 'Pairing expired. Start again.'],
  connected: ['此空间已经连接。', 'This space is already connected.'],
  service: ['服务响应异常，请检查服务地址和版本。', 'Unexpected response. Check service URL and version.'],
}
export function pairProblem(code: string, zh: boolean) {
  return errors[code]?.[zh ? 0 : 1] ?? (zh ? '操作失败，请重试。' : 'Operation failed. Retry.')
}
type Info = { problem?: string; origin: string; fingerprint?: string; subject?: string; expires?: string }
export function PrivateCA({
  url,
  zh,
  call,
  onSaved,
}: {
  url: string
  zh: boolean
  call: (input: unknown) => Promise<unknown>
  onSaved: () => void
}) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [info, setInfo] = useState<Info>()
  const [candidate, setCandidate] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  async function run(action: string, file?: File) {
    setBusy(true)
    setNotice('')
    try {
      if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
        setNotice(pairProblem('https', zh))
        return
      }
      let pem = action === 'saveCA' ? candidate : undefined
      if (action === 'inspectCA') {
        setCandidate(undefined)
        setInfo(undefined)
        if (!file || file.size > 16384) {
          setNotice(pairProblem('invalidCA', zh))
          return
        }
        pem = await file.text()
        if (!/^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim())) {
          setNotice(pairProblem('invalidCA', zh))
          return
        }
      }
      const result = (await call({ action, baseUrl: url, pem, fingerprint: info?.fingerprint })) as Info
      if (result.problem) {
        setNotice(pairProblem(result.problem, zh))
        return
      }
      setInfo(result)
      setCandidate(action === 'inspectCA' ? pem : undefined)
      if (action === 'saveCA') {
        onSaved()
        setNotice(t('TLS 验证通过，已保存。现在可以开始配对。', 'TLS verified and saved. Start pairing now.'))
      }
      if (!result.fingerprint) setNotice(t('使用默认信任库。', 'Using default trust.'))
    } catch {
      setNotice(pairProblem('', zh))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details>
      <summary>{t('私有 CA 证书（可选）', 'Private CA certificate (optional)')}</summary>
      <p>
        {t(
          '先填写上方服务地址。仅信任管理员提供并核对过指纹的根证书。此设置替换该主机和端口下所有空间的默认信任，不影响系统。',
          'Enter the URL above. Verify the root fingerprint with your administrator. Overrides default trust for all spaces on this host and port only.',
        )}
      </p>
      <div className="rd-actions">
        <button type="button" disabled={busy} onClick={() => run('showCA')}>
          {t('查看当前配置', 'Show current trust')}
        </button>
        <label>
          {t('导入根证书', 'Import root CA')}
          <input
            type="file"
            accept=".crt,.pem,.cer"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void run('inspectCA', file)
            }}
          />
        </label>
      </div>
      {info?.fingerprint && (
        <div style={{ overflowWrap: 'anywhere' }}>
          <strong>{info.origin}</strong>
          <p>
            {info.subject} · {info.expires}
          </p>
          <p>SHA-256: {info.fingerprint}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (candidate) void run('saveCA')
              else void run('removeCA')
            }}
          >
            {candidate
              ? t('核对指纹后验证并保存（替换原配置）', 'Verify and save (replace existing)')
              : t('移除此服务的私有 CA', 'Remove private CA for this service')}
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  )
}
