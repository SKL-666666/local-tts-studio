/**
 * 图寻参数 · DSH Web 客户端半边
 *
 * 在全局左侧栏注册「图寻参数」入口，并在主区域注册同名调参页面。
 * 读写走 Host 路由 /plugins/dsh-tuxun-knowledge/config（同源、带 DSH 鉴权）。
 * 本文件是手写的浏览器模块，不经过构建；加载器格式参考 dsh-harmony-watch。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tuxun-knowledge',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState, useCallback } = React
    const module = { exports: {} }
    const exports = module.exports

    const PANEL_ID = 'dsh-tuxun-knowledge'
    const ENDPOINT = '/plugins/dsh-tuxun-knowledge/config'
    const inject = ['slots']
    const KEY_FIELDS = [
      {
        name: 'baiduAk', label: '百度全景 AK（中国区街景主源）',
        hint: '须为浏览器/移动端类型 AK；坐标在中国大陆范围时优先用百度全景，失败或额度未放行自动回退 KartaView 免 Key。',
        url: 'https://lbsyun.baidu.com/apiconsole/key',
        urlLabel: '百度地图开放平台 · 应用 → 浏览器端 AK',
      },
      {
        name: 'kartaviewToken', label: 'KartaView Access Token（全球街景主源）',
        hint: '免费账号的认证 Token；填了以后 KartaView 请求优先带认证头，失败/额度未放行自动回退公开接口。',
        url: 'https://kartaview.org/',
        urlLabel: 'KartaView 官网 · 注册/登录后查看 API 与 Token 获取方式',
      },
      {
        name: 'tomtomKey', label: 'TomTom API Key（卫星主源）',
        hint: '填了以后卫星图优先用 TomTom Orbis Satellite（单张 256px 瓦片），失败/额度未放行自动回退 Esri 免 Key。',
        url: 'https://docs.tomtom.com/platform/documentation/my-tomtom/how-to-get-a-tomtom-api-key/',
        urlLabel: 'TomTom 官方 · 如何获取 API Key',
      },
      {
        name: 'openTopoKey', label: 'OpenTopography API Key（地形主源）',
        hint: '填了以后地形高程优先用 OpenTopography COP30（30 米，半幅 ≤10 km；返回 AAIGrid），失败/额度未放行/更大范围自动回退 Open-Meteo 免 Key。',
        url: 'https://portal.opentopography.org/requestService?service=api',
        urlLabel: 'OpenTopography Portal · 登录后申请 API Key',
      },
    ]

    function requestUrl(path) {
      const base = globalThis.document?.baseURI
      if (base === undefined) return path
      try {
        const url = new URL(String(path).replace(/^\/+/u, ''), base)
        return url.pathname + url.search
      } catch {
        return path
      }
    }

    async function requestJson(method, body) {
      let response
      try {
        response = await fetch(requestUrl(ENDPOINT), {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          ...(body === undefined
            ? {}
            : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        })
      } catch (err) {
        throw new Error('连接不到 DSH 的图寻参数接口：' + String(err?.message ?? err))
      }
      const text = await response.text()
      let json
      try {
        json = JSON.parse(text)
      } catch {
        throw new Error(
          response.status === 401 || response.status === 403
            ? '没有权限访问图寻参数（' + response.status + '），请确认已登录 DSH。'
            : '接口返回的不是 JSON（HTTP ' + response.status + '）',
        )
      }
      if (!response.ok || json.ok !== true) {
        throw new Error(json.error || '请求失败（HTTP ' + response.status + '）')
      }
      return json
    }

    function makeDraft(policy) {
      const services = {}
      for (const [name, cfg] of Object.entries(policy?.services ?? {})) {
        services[name] = { dailyLimit: String(cfg.dailyLimit ?? ''), enabled: cfg.enabled !== false }
      }
      const percent = Number(policy?.perImageFraction) * 100
      return {
        timezone: String(policy?.timezone ?? 'Asia/Shanghai'),
        dailyImageLimit: String(policy?.dailyImageLimit ?? ''),
        perImagePercent: Number.isFinite(percent) ? String(Number(percent.toFixed(4))) : '',
        perImageTimeMinutes: String(policy?.perImageTimeMinutes ?? 15),
        dailyTimeMinutes: String(policy?.dailyTimeMinutes ?? 180),
        timeWarnPercent: String(policy?.timeWarnPercent ?? 80),
        enforceTimeBudget: policy?.enforceTimeBudget !== false,
        note: String(policy?.note ?? ''),
        services,
      }
    }

    function buildPolicy(policy, draft) {
      const services = {}
      for (const [name, cfg] of Object.entries(policy.services ?? {})) {
        services[name] = {
          ...cfg,
          dailyLimit: Number(draft.services?.[name]?.dailyLimit),
          enabled: draft.services?.[name]?.enabled !== false,
        }
      }
      return {
        ...policy,
        timezone: String(draft.timezone).trim(),
        dailyImageLimit: Number(draft.dailyImageLimit),
        perImageFraction: Number(draft.perImagePercent) / 100,
        perImageTimeMinutes: Number(draft.perImageTimeMinutes),
        dailyTimeMinutes: Number(draft.dailyTimeMinutes),
        timeWarnPercent: Number(draft.timeWarnPercent),
        enforceTimeBudget: Boolean(draft.enforceTimeBudget),
        note: String(draft.note ?? ''),
        services,
      }
    }

    const CSS = `
.txp-root{height:100%;width:100%;overflow-y:auto;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55}
.txp-wrap{box-sizing:border-box;max-width:900px;margin:0 auto;padding:22px 18px 64px}
.txp-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.txp-title{margin:0 0 5px;font-size:22px;font-weight:650;letter-spacing:-.01em}
.txp-sub{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px}
.txp-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.txp-btn{font:inherit;font-size:13px;line-height:1.3;padding:7px 13px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer;white-space:nowrap}
.txp-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}
.txp-btn.primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground);font-weight:600}
.txp-btn.primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill));border-color:transparent}
.txp-btn:disabled{opacity:.5;cursor:default}
.txp-card{margin-top:14px;padding:16px;border-radius:13px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);box-sizing:border-box}
.txp-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
.txp-card-title{margin:0;font-size:14px;font-weight:650}
.txp-muted{color:var(--dsw-alias-label-secondary);font-size:12px}
.txp-hero{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.txp-stat{padding:12px;border-radius:10px;background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-1));border:1px solid var(--dsw-alias-border-l1)}
.txp-stat-label{color:var(--dsw-alias-label-secondary);font-size:12px;margin-bottom:4px}
.txp-stat-value{font-size:20px;font-weight:650;font-variant-numeric:tabular-nums}
.txp-stat-note{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;margin-top:3px;overflow-wrap:anywhere}
.txp-alert{margin-top:12px;padding:10px 12px;border-radius:9px;font-size:13px;overflow-wrap:anywhere}
.txp-alert.error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 12%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 40%,transparent);color:var(--dsw-alias-state-error-primary,#e5484d)}
.txp-alert.ok{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 12%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 40%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.txp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.txp-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.txp-field>span{font-size:12px;color:var(--dsw-alias-label-secondary)}
.txp-input{width:100%;box-sizing:border-box;font:inherit;font-size:13px;line-height:1.4;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:7px 9px;outline:none}
.txp-input:focus{border-color:var(--dsw-alias-brand-primary)}
.txp-full{grid-column:1/-1}
.txp-services{display:grid;grid-template-columns:repeat(auto-fit,minmax(235px,1fr));gap:10px}
.txp-svc{padding:12px;border-radius:10px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);min-width:0}
.txp-svc.off{opacity:.62}
.txp-svc-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.txp-svc-name{font-weight:600;overflow-wrap:anywhere}
.txp-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary)}
.txp-svc-use{margin-top:8px;font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;flex-direction:column;gap:5px}
.txp-bar{height:5px;border-radius:99px;background:var(--dsw-alias-border-l1);overflow:hidden}
.txp-bar>i{display:block;height:100%;border-radius:99px;background:var(--dsw-alias-brand-primary)}
.txp-svc-use.warn .txp-bar>i{background:var(--dsw-alias-state-error-primary,#e5484d)}
.txp-check{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none;white-space:normal}
.txp-check input{width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
.txp-check input:disabled{cursor:default}
.txp-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}
.txp-key-link{display:inline-block;width:fit-content;font-size:12px;color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
.txp-foot{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
@media(max-width:520px){.txp-wrap{padding:16px 12px 56px}.txp-title{font-size:19px}.txp-card{padding:13px}}
`

    function PanelIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('circle', { cx: 12, cy: 12, r: 8.5 }),
        h('path', { d: 'M15.8 8.2l-2.2 5.4-5.4 2.2 2.2-5.4z' }),
      )
    }

    function NumField({ label, value, onChange, hint, ...rest }) {
      return h(
        'label',
        { className: 'txp-field' },
        h('span', null, label),
        h('input', {
          className: 'txp-input', type: 'number', inputMode: 'decimal', value,
          onChange: (event) => onChange(event.target.value), ...rest,
        }),
        hint ? h('span', { className: 'txp-muted' }, hint) : null,
      )
    }

    function minutesText(seconds) {
      const n = Math.max(0, Number(seconds) || 0) / 60
      return n.toFixed(1)
    }

    function QuotaCards({ status }) {
      if (!status) return null
      const services = status.services ?? {}
      const used = Number(status.imagesUsed || 0) || 0
      const limit = Number(status.dailyImageLimit || 0) || 0
      const tb = status.timeBudget
      return h(
        React.Fragment,
        null,
        h(
          'section',
          { className: 'txp-hero', 'aria-label': '今日图寻配额概览' },
          h('div', { className: 'txp-stat' },
            h('div', { className: 'txp-stat-label' }, '今日图片任务'),
            h('div', { className: 'txp-stat-value' }, used + ' / ' + limit),
            h('div', { className: 'txp-stat-note' }, '日期 ' + (status.day || '—')),
          ),
          h('div', { className: 'txp-stat' },
            h('div', { className: 'txp-stat-label' }, '当前图片'),
            h('div', { className: 'txp-stat-value', style: { fontSize: '15px' } }, status.activeImage?.title || '尚未开启'),
            h('div', { className: 'txp-stat-note' }, status.activeImage?.id || '开始第一张图片任务后自动创建'),
          ),
          h('div', { className: 'txp-stat' },
            h('div', { className: 'txp-stat-label' }, '每图每服务比例'),
            h('div', { className: 'txp-stat-value' }, Number(status.fraction) * 100 + '%'),
            h('div', { className: 'txp-stat-note' }, '时区 ' + (status.timezone || '—') + ' · 今日审计 ' + (status.auditsToday ?? 0) + ' 条'),
          ),
          tb ? h('div', { className: 'txp-stat' },
            h('div', { className: 'txp-stat-label' }, '今日时间预算'),
            h('div', { className: 'txp-stat-value', style: { fontSize: '17px' } }, minutesText(tb.dailyUsedSeconds) + ' / ' + tb.dailyMinutes + ' 分钟'),
            h('div', { className: 'txp-stat-note' },
              '本图 ' + (tb.active ? minutesText(tb.perImageUsedSeconds) + ' / ' + tb.perImageMinutes + ' 分钟' : '未计时') +
              ' · 提醒 ' + tb.warnPercent + '% · ' + (tb.enforce ? '到点暂停外部查询' : '仅提醒'),
            ),
          ) : null,
        ),
        h(
          'div',
          { className: 'txp-services', style: { marginTop: '10px' } },
          ...Object.entries(services).map(([name, item]) => {
            const cap = Number(item.dailyLimit) || 1
            const count = Number(item.usedToday) || 0
            const pct = Math.min(100, Math.max(0, Math.round((count / cap) * 100)))
            const warn = count >= cap
            const unit = item.unit || '次'
            return h(
              'div',
              { className: 'txp-stat', key: name },
              h('div', { className: 'txp-stat-label' }, (item.label || name) + (item.enabled === false ? '（已停用）' : '') + ' · 今日已用'),
              h('div', { className: 'txp-stat-value', style: { fontSize: '16px' } }, count + ' / ' + cap + ' ' + unit),
              h('div', { className: 'txp-bar' }, h('i', { style: { width: pct + '%' } })),
              h('div', { className: 'txp-stat-note' },
                '每图上限 ' + (item.perImageLimit ?? '—') + ' ' + unit +
                ' · 当前图已用 ' + (item.usedByActiveImage ?? 0) +
                (item.approvedExtraForActiveImage ? '（另批 ' + item.approvedExtraForActiveImage + '）' : ''),
              ),
            )
          }),
        ),
      )
    }

    function ConfigPage({ onBack }) {
      const [policy, setPolicy] = useState(null)
      const [status, setStatus] = useState(null)
      const [draft, setDraft] = useState(null)
      const [keyStatus, setKeyStatus] = useState(null)
      const [keyDraft, setKeyDraft] = useState({})
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')

      const applyResponse = useCallback((json) => {
        setPolicy(json.policy)
        setStatus(json.status)
        setDraft(makeDraft(json.policy))
        setKeyStatus(json.keys ?? null)
        setKeyDraft({})
      }, [])

      const refresh = useCallback(() => {
        setLoading(true)
        setError('')
        setNotice('')
        return requestJson('GET')
          .then((json) => { applyResponse(json); })
          .catch((err) => setError(String(err?.message ?? err)))
          .finally(() => setLoading(false))
      }, [applyResponse])

      useEffect(() => { refresh() }, [refresh])

      const save = useCallback(() => {
        if (!policy || !draft || saving) return
        setSaving(true)
        setError('')
        setNotice('')
        const payload = buildPolicy(policy, draft)
        const keyChanges = {}
        for (const field of KEY_FIELDS) {
          const value = String(keyDraft[field.name] ?? '').trim()
          if (value) keyChanges[field.name] = value
        }
        if (Object.keys(keyChanges).length) payload.keys = keyChanges
        requestJson('POST', payload)
          .then((json) => {
            applyResponse(json)
            setNotice('已保存。新的配额参数和 Key 通道从下一次工具调用开始生效。')
          })
          .catch((err) => setError(String(err?.message ?? err)))
          .finally(() => setSaving(false))
      }, [policy, draft, keyDraft, saving, applyResponse])

      const reset = useCallback(() => {
        if (policy) {
          setDraft(makeDraft(policy))
          setError('')
          setNotice('已恢复为上次保存的参数。')
        }
      }, [policy])

      const setField = (key) => (value) => setDraft((prev) => ({ ...prev, [key]: value }))
      const setServiceLimit = (name) => (value) => setDraft((prev) => ({
        ...prev,
        services: { ...prev.services, [name]: { ...(prev.services?.[name] ?? {}), dailyLimit: value } },
      }))
      const setServiceEnabled = (name) => (value) => setDraft((prev) => ({
        ...prev,
        services: { ...prev.services, [name]: { ...(prev.services?.[name] ?? {}), enabled: value } },
      }))

      return h(
        'div',
        { className: 'txp-root' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'txp-wrap' },
          h(
            'header',
            { className: 'txp-head' },
            h(
              'div',
              null,
              h('h1', { className: 'txp-title' }, '图寻参数'),
              h('p', { className: 'txp-sub' }, '调整每日图片任务、时间预算、闸门、各服务额度与可选的服务 Key；保存后立即写入本机配置，下一次工具调用生效。'),
            ),
            h(
              'div',
              { className: 'txp-actions' },
              typeof onBack === 'function' ? h('button', { type: 'button', className: 'txp-btn', onClick: onBack }, '← 返回会话') : null,
              h('button', { type: 'button', className: 'txp-btn', onClick: refresh, disabled: loading || saving }, loading ? '读取中…' : '刷新'),
            ),
          ),
          error ? h('div', { className: 'txp-alert error', role: 'alert' }, error) : null,
          notice ? h('div', { className: 'txp-alert ok', role: 'status' }, notice) : null,
          h(
            'div',
            { className: 'txp-card' },
            h('div', { className: 'txp-card-head' },
              h('h2', { className: 'txp-card-title' }, '今日用量'),
              h('span', { className: 'txp-muted' }, '只读 · 来自证据与配额账本'),
            ),
            status ? h(QuotaCards, { status }) : h('div', { className: 'txp-muted' }, loading ? '正在读取配额状态…' : '暂无状态'),
          ),
          draft && policy
            ? h(
                'form',
                { onSubmit: (event) => { event.preventDefault(); save() } },
                h(
                  'div',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' }, h('h2', { className: 'txp-card-title' }, '全局参数')),
                  h(
                    'div',
                    { className: 'txp-grid' },
                    h(NumField, {
                      label: '每日图片任务上限', value: draft.dailyImageLimit, min: 1, max: 10000, step: 1,
                      onChange: setField('dailyImageLimit'), hint: '每天最多开启的图片任务数（1–10000）',
                    }),
                    h(NumField, {
                      label: '每图每服务预算比例（%）', value: draft.perImagePercent, min: 0.01, max: 100, step: 0.5,
                      onChange: setField('perImagePercent'), hint: '每张图每服务上限 = max(1, ⌊服务日额度 × 比例⌋)',
                    }),
                    h(NumField, {
                      label: '单图时间预算（分钟）', value: draft.perImageTimeMinutes, min: 1, max: 240, step: 1,
                      onChange: setField('perImageTimeMinutes'), hint: '从开案到封案的墙钟时间，范围 1–240 分钟；默认 15 分钟',
                    }),
                    h(NumField, {
                      label: '每日总时间预算（分钟）', value: draft.dailyTimeMinutes, min: 1, max: 1440, step: 1,
                      onChange: setField('dailyTimeMinutes'), hint: '当天所有图片案件的累计用时，范围 1–1440 分钟；默认 180 分钟',
                    }),
                    h(NumField, {
                      label: '时间提醒阈值（%）', value: draft.timeWarnPercent, min: 50, max: 100, step: 5,
                      onChange: setField('timeWarnPercent'), hint: '达到预算的该百分比时在工具结果里提醒收束；默认 80%',
                    }),
                    h(
                      'div',
                      { className: 'txp-field' },
                      h('span', null, '时间预算到点后'),
                      h(
                        'label',
                        { className: 'txp-check' },
                        h('input', {
                          type: 'checkbox', checked: draft.enforceTimeBudget !== false,
                          onChange: (e) => setField('enforceTimeBudget')(e.target.checked),
                        }),
                        h('span', null, '暂停该图新的外部查询（推荐）'),
                      ),
                      h('span', { className: 'txp-muted' }, '开启：到点后 acquire 会被拒绝，不扣额度；关闭：只提醒模型收束'),
                    ),
                    h(
                      'label',
                      { className: 'txp-field' },
                      h('span', null, '每日重置时区'),
                      h('input', { className: 'txp-input', type: 'text', value: draft.timezone, onChange: (e) => setField('timezone')(e.target.value), placeholder: 'Asia/Shanghai' }),
                      h('span', { className: 'txp-muted' }, 'IANA 时区名，如 Asia/Shanghai'),
                    ),
                    h(
                      'label',
                      { className: 'txp-field txp-full' },
                      h('span', null, '备注（可选）'),
                      h('textarea', { className: 'txp-input', rows: 2, value: draft.note, onChange: (e) => setField('note')(e.target.value), placeholder: '例如：周末放宽、某服务临时降额……' }),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' },
                    h('h2', { className: 'txp-card-title' }, '服务 Key（可选）'),
                    h('span', { className: 'txp-muted' }, '未填时自动使用免 Key 通道'),
                  ),
                  h('p', { className: 'txp-note', style: { marginBottom: '10px' } },
                    '填了 Key，工具会直接优先调用对应的 Key 通道；Key 额度闸门未放行或请求失败时，自动回退到免 Key 备选。Key 只保存在本机 data/provider-keys.json（不回传明文，不进入 Git），也可用环境变量提供。当前只显示是否已配置和掩码尾号。',
                  ),
                  keyStatus
                    ? h('div', { className: 'txp-grid' },
                        ...KEY_FIELDS.map((field) => {
                          const st = keyStatus[field.name]
                          const stateLabel = st?.configured
                            ? '已配置（' + (st.source === 'env' ? '环境变量 ' + st.env : st.hint) + '）'
                            : '未配置 · 自动用免 Key'
                          return h(
                            'label',
                            { className: 'txp-field txp-full', key: field.name },
                            h('span', null, field.label + ' · ' + stateLabel),
                            h('input', {
                              className: 'txp-input', type: 'password', autoComplete: 'off', spellCheck: false,
                              value: keyDraft[field.name] ?? '',
                              placeholder: st?.configured ? '已保存 · 留空保持当前 Key，输入新值可覆盖' : '粘贴 Key；留空不设置',
                              onChange: (event) => {
                                const value = event.target.value
                                setKeyDraft((prev) => ({ ...prev, [field.name]: value }))
                              },
                            }),
                            h('span', { className: 'txp-muted' }, field.hint),
                            h('a', {
                              className: 'txp-key-link', href: field.url, target: '_blank', rel: 'noopener noreferrer',
                            }, '获取 Key：' + field.urlLabel + ' ↗'),
                          )
                        }),
                      )
                    : h('div', { className: 'txp-muted' },
                      loading
                        ? '正在读取 Key 状态…'
                        : '当前 DSH 主进程还没有加载带 Key 的设置接口。请完全退出 DeepSeek Harness（含托盘图标）后重新打开，再回到这里填写。',
                    ),
                ),
                h(
                  'div',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' },
                    h('h2', { className: 'txp-card-title' }, '各服务每日额度'),
                    h('span', { className: 'txp-muted' }, '用于配额闸门；实际免费额度以服务商为准'),
                  ),
                  h(
                    'div',
                    { className: 'txp-services' },
                    ...Object.entries(policy.services ?? {}).map(([name, cfg]) => {
                      const live = status?.services?.[name]
                      const unit = live?.unit || cfg.unit || '次'
                      const svcEnabled = draft.services?.[name]?.enabled !== false
                      return h(
                        'div',
                        { className: 'txp-svc' + (svcEnabled ? '' : ' off'), key: name },
                        h('div', { className: 'txp-svc-head' },
                          h('span', { className: 'txp-svc-name' }, live?.label || cfg.label || name),
                          h('code', { className: 'txp-code' }, name),
                        ),
                        h('label', { className: 'txp-check', style: { marginBottom: '8px' } },
                          h('input', {
                            type: 'checkbox', checked: svcEnabled,
                            onChange: (event) => setServiceEnabled(name)(event.target.checked),
                          }),
                          '启用此服务（停用后 acquire 会被拒绝）',
                        ),
                        h(NumField, {
                          label: '每日上限（' + unit + '）', value: draft.services?.[name]?.dailyLimit ?? '',
                          min: 1, max: 100000000, step: 1, onChange: setServiceLimit(name), disabled: !svcEnabled,
                        }),
                        h('div', { className: 'txp-svc-use' },
                          h('span', null, svcEnabled
                            ? '今天已用 ' + (live?.usedToday ?? 0) + ' / ' + (live?.dailyLimit ?? cfg.dailyLimit) + ' ' + unit + ' · 每图上限 ' + (live?.perImageLimit ?? '—')
                            : '已停用 · 保存后该服务不会被 acquire；如需恢复勾选上方开关'),
                        ),
                      )
                    }),
                  ),
                ),
                h(
                  'div',
                  { className: 'txp-foot' },
                  h('button', { type: 'submit', className: 'txp-btn primary', disabled: saving || loading }, saving ? '保存中…' : '保存并立即生效'),
                  h('button', { type: 'button', className: 'txp-btn', onClick: reset, disabled: saving || loading }, '恢复为已保存值'),
                ),
                h('p', { className: 'txp-note', style: { marginTop: '10px' } },
                  '配额与时间预算都是本地、工具层的协作式闸门，不改变服务商真实计费；时间按开案到封案的墙钟累计，离开请封案。请把额度设在服务商免费范围之内。保存前会校验参数，非法值会被拒绝且不会覆盖旧文件。',
                ),
              )
            : h('div', { className: 'txp-card' }, h('span', { className: 'txp-muted' }, loading ? '正在读取参数…' : '没有可编辑的参数')),
        ),
      )
    }

    function apply(ctx) {
      const slots = ctx.get ? ctx.get('slots') : undefined
      if (!slots) return
      const back = () => {
        try { ctx.get('layout')?.selectPanel(null) } catch {}
      }
      slots.inject('sidebar.panellist', () =>
        slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: '图寻参数' }, PanelIcon),
      )
      slots.inject('main', () =>
        slots.register({ name: 'main', key: PANEL_ID }, () => h(ConfigPage, { onBack: back })),
      )
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
