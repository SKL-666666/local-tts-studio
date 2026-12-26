/**
 * 图寻设置 · DSH Web 客户端半边
 *
 * 在全局左侧栏注册「图寻设置」入口，并在主区域注册同名调参页面。
 * 读写走 Host 路由 /plugins/dsh-tuxun-knowledge/config（同源、带 DSH 鉴权）。
 * 本文件是手写的浏览器模块，不经过构建；加载器格式参考 dsh-harmony-watch。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tuxun-knowledge',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
const { useEffect, useLayoutEffect, useState, useCallback, useRef, useMemo } = React
    const module = { exports: {} }
    const exports = module.exports

    const PANEL_ID = 'dsh-tuxun-knowledge'
    const ENDPOINT = '/plugins/dsh-tuxun-knowledge/config'
    const MAP_ENDPOINT = '/plugins/dsh-tuxun-knowledge/map'
    const MAP_KIND = 'tuxun-map'
    const MAP_TAB_ID = 'dsh-tuxun-knowledge.map'
    const TUXUN_PRESET = 'tuxun'
    const buttonStyle = {
      font: 'inherit', fontSize: 13, lineHeight: 1.35, padding: '7px 12px', borderRadius: 9,
      border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))',
      background: 'var(--dsw-alias-bg-layer-2, #242a36)', color: 'var(--dsw-alias-label-primary, #e5e7eb)',
      cursor: 'pointer', whiteSpace: 'nowrap',
    }
    const inject = ['slots', 'sidebarRightTabs', 'sidebarRight']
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

    // 右侧栏「图寻地点图」只跟随当前打开的会话：会话 ID 与预设都从 DSH 客户端服务实时读取。
    function activeSessionId(ctx) {
      try {
        return String(ctx?.get?.('uiSession')?.adapter?.current?.getSnapshot?.()?.key ?? '').trim()
      } catch { return '' }
    }
    function matchesTuxunPreset(value) {
      return typeof value === 'string' && (value === TUXUN_PRESET || value.includes('图寻'))
    }
    function isTuxunPreset(ctx, sessionId) {
      const sid = String(sessionId ?? '').trim()
      if (!sid) return false
      try {
        const sessions = ctx?.get?.('sessions')
        const live = sessions?.binding?.(sid)?.session?.projections?.faceOf?.('agentPreset')?.getSnapshot?.()
        if (typeof live === 'string') return matchesTuxunPreset(live)
        const snap = sessions?.getSnapshot?.()
        if (matchesTuxunPreset(snap?.projectionsBySession?.[sid]?.values?.agentPreset)) return true
        if (matchesTuxunPreset(snap?.items?.find(item => item.id === sid)?.projectionValues?.agentPreset)) return true
      } catch { /* 服务尚未就绪时按非图寻处理，避免串会话 */ }
      return false
    }
    function isTuxunSession(ctx) {
      return isTuxunPreset(ctx, activeSessionId(ctx))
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
        throw new Error('连接不到 DSH 的图寻设置接口：' + String(err?.message ?? err))
      }
      const text = await response.text()
      let json
      try {
        json = JSON.parse(text)
      } catch {
        throw new Error(
          response.status === 401 || response.status === 403
            ? '没有权限访问图寻设置（' + response.status + '），请确认已登录 DSH。'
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
  toolCallLimit: String(policy?.toolCallLimit ?? 0),
        dailyTimeMinutes: String(policy?.dailyTimeMinutes ?? 180),
        timeWarnPercent: String(policy?.timeWarnPercent ?? 80),
        enforceTimeBudget: false, // 0.26.0：时间预算只提醒收敛，不禁用工具
        note: String(policy?.note ?? ''),
        customPrompt: String(policy?.customPrompt ?? ''),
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
        toolCallLimit: Number(draft.toolCallLimit),
        dailyTimeMinutes: Number(draft.dailyTimeMinutes),
        timeWarnPercent: Number(draft.timeWarnPercent),
        enforceTimeBudget: false,
        note: String(draft.note ?? ''),
        customPrompt: String(draft.customPrompt ?? ''),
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
.txp-modes{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.txp-mode{font:inherit;text-align:left;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-1));border:1px solid var(--dsw-alias-border-l2);border-radius:11px;padding:11px 12px;cursor:pointer;display:flex;flex-direction:column;gap:4px}
.txp-mode:hover{border-color:var(--dsw-alias-brand-primary)}
.txp-mode.active{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 13%,var(--dsw-alias-bg-layer-2));box-shadow:0 0 0 1px var(--dsw-alias-brand-primary) inset}
.txp-mode-name{font-size:14px;font-weight:650}
.txp-mode-desc{font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary)}
.txp-details{margin-top:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:13px;background:var(--dsw-alias-bg-layer-2)}
.txp-details>summary{cursor:pointer;padding:13px 16px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);list-style-position:inside}
.txp-details[open]>summary{border-bottom:1px solid var(--dsw-alias-border-l1)}
.txp-details-body{padding:14px 16px}
.txp-details-body .txp-card{margin-top:12px}
.txp-details-body .txp-card:first-child{margin-top:0}
.txp-prompt{min-height:128px;resize:vertical;line-height:1.6}
.txp-pill{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:99px;font-size:11px;font-weight:600;color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);vertical-align:middle}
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
            h('div', { className: 'txp-stat-label' }, '计次服务每图比例'),
            h('div', { className: 'txp-stat-value' }, Number(status.fraction) * 100 + '%'),
            h('div', { className: 'txp-stat-note' }, '仅适用于尚未豁免的计次服务；地理实测不限次数 · 时区 ' + (status.timezone || '—')),
          ),
          tb ? h('div', { className: 'txp-stat' },
            h('div', { className: 'txp-stat-label' }, '今日时间预算'),
            h('div', { className: 'txp-stat-value', style: { fontSize: '17px' } }, minutesText(tb.dailyUsedSeconds) + ' / ' + tb.dailyMinutes + ' 分钟'),
            h('div', { className: 'txp-stat-note' },
              '本图 ' + (tb.active ? minutesText(tb.perImageUsedSeconds) + ' / ' + tb.perImageMinutes + ' 分钟' : '未计时') +
              (tb.active ? ' · 可选普通工具 ' + (tb.toolCallsUsed ?? 0) + ' / ' + (tb.toolCallLimit ? tb.toolCallLimit : '不限') + ' 次' : '') +
              ' · 提醒 ' + tb.warnPercent + '% · 到点仅提醒收敛，不禁用工具',
            ),
          ) : null,
        ),
        h(
          'div',
          { className: 'txp-services', style: { marginTop: '10px' } },
          ...Object.entries(services).map(([name, item]) => {
            const count = Number(item.usedToday) || 0
            const unit = item.unit || '次'
            const unlimited = item.unlimited === true
            const hardCapped = item.hardCapped === true
            const cap = Number(item.dailyLimit) || 1
            const activeCount = Number(item.usedByActiveImage) || 0
            const perImageCap = Number(item.perImageLimit) || 1
            const pct = unlimited ? 0 : hardCapped
              ? Math.min(100, Math.max(0, Math.round((activeCount / perImageCap) * 100)))
              : Math.min(100, Math.max(0, Math.round((count / cap) * 100)))
            const warn = !unlimited && (hardCapped ? activeCount >= perImageCap : count >= cap)
            const valueText = unlimited
              ? count + ' ' + unit + '（不限次数）'
              : hardCapped
                ? '今日已登记 ' + count + ' ' + unit
                : count + ' / ' + cap + ' ' + unit
            const noteText = unlimited
              ? '地理实测：自动登记，只记录用量 · 本图已登记 ' + activeCount + ' ' + unit
              : hardCapped
                ? '每图硬上限 ' + perImageCap + ' ' + unit + ' · 本图已用 ' + activeCount + '（不可追加）'
                : '每图上限 ' + (item.perImageLimit ?? '—') + ' ' + unit + ' · 当前图已用 ' + activeCount +
                  (item.approvedExtraForActiveImage ? '（另批 ' + item.approvedExtraForActiveImage + '）' : '')
            return h(
              'div',
              { className: 'txp-stat', key: name },
              h('div', { className: 'txp-stat-label' }, (item.label || name) + (item.enabled === false ? '（已停用）' : '') + (unlimited ? ' · 今日已登记' : ' · 今日已用')),
              h('div', { className: 'txp-stat-value', style: { fontSize: '16px' } }, valueText),
              unlimited ? null : h('div', { className: 'txp-bar' }, h('i', { style: { width: pct + '%' } })),
              h('div', { className: 'txp-stat-note' },
                noteText,
              ),
            )
          }),
        ),
      )
    }

    const MODE_PRESETS = [
      { id: 'quick', name: '快速', desc: '5 分钟 · 15 次工具调用', values: { perImageTimeMinutes: 5, toolCallLimit: 15, dailyTimeMinutes: 120 } },
  { id: 'standard', name: '标准', desc: '15 分钟 · 不限工具次数', values: { perImageTimeMinutes: 15, toolCallLimit: 0, dailyTimeMinutes: 180 } },
  { id: 'deep', name: '深挖', desc: '30 分钟 · 不限工具次数', values: { perImageTimeMinutes: 30, toolCallLimit: 0, dailyTimeMinutes: 360 } },
  { id: 'marathon', name: '长考', desc: '60 分钟 · 不限工具次数', values: { perImageTimeMinutes: 60, toolCallLimit: 0, dailyTimeMinutes: 720 } },
    ]

    function activeModeOf(draft) {
      if (!draft) return null
      return MODE_PRESETS.find((preset) =>
        Number(draft.perImageTimeMinutes) === preset.values.perImageTimeMinutes &&
        Number(draft.toolCallLimit) === preset.values.toolCallLimit &&
        Number(draft.dailyTimeMinutes) === preset.values.dailyTimeMinutes,
      ) ?? null
    }

    // 简版设置页：只露每题时长、工具调用上限、常用模式与自定义补充提示词；完整配额/Key 收进「高级设置」。
    function SimpleConfigPage({ onBack }) {
      const [policy, setPolicy] = useState(null)
      const [status, setStatus] = useState(null)
      const [draft, setDraft] = useState(null)
      const [keyDraft, setKeyDraft] = useState({})
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [showAdvanced, setShowAdvanced] = useState(false)

      const applyResponse = useCallback((json) => {
        setPolicy(json.policy)
        setStatus(json.status)
        setDraft(makeDraft(json.policy))
        setKeyDraft({})
      }, [])

      const refresh = useCallback(() => {
        setLoading(true)
        setError('')
        setNotice('')
        return requestJson('GET')
          .then((json) => { applyResponse(json) })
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
            setNotice('已保存并立即生效：下一次工具调用即按新上限执行。')
          })
          .catch((err) => setError(String(err?.message ?? err)))
          .finally(() => setSaving(false))
      }, [policy, draft, keyDraft, saving, applyResponse])

      const reset = useCallback(() => {
        if (!policy) return
        setDraft(makeDraft(policy))
        setError('')
        setNotice('已恢复为上次保存的参数。')
      }, [policy])

      const setField = (key) => (value) => setDraft((prev) => ({ ...prev, [key]: value }))
      const applyMode = (preset) => {
        setDraft((prev) => ({
          ...prev,
          perImageTimeMinutes: String(preset.values.perImageTimeMinutes),
          toolCallLimit: String(preset.values.toolCallLimit),
          dailyTimeMinutes: String(preset.values.dailyTimeMinutes),
          timeWarnPercent: '80',
          enforceTimeBudget: false,
        }))
        setError('')
        setNotice('已套用「' + preset.name + '」模式；点击下方「保存并立即生效」后生效。')
      }

      if (showAdvanced) {
        return h(ConfigPage, { onBack: () => setShowAdvanced(false), backLabel: '← 返回图寻设置' })
      }

      const activeMode = activeModeOf(draft)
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
              h('h1', { className: 'txp-title' }, '图寻设置'),
              h('p', { className: 'txp-sub' }, '每题时长、工具调用上限、常用模式与补充提示词；保存后立即生效。'),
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
          draft && policy
            ? h(
                'form',
                { onSubmit: (event) => { event.preventDefault(); save() } },
                h(
                  'section',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' },
                    h('h2', { className: 'txp-card-title' }, '常用模式'),
                    h('span', { className: 'txp-muted' }, activeMode ? '当前：' + activeMode.name : '当前：自定义'),
                  ),
                  h(
                    'div',
                    { className: 'txp-modes' },
                    ...MODE_PRESETS.map((preset) => h(
                      'button',
                      {
                        key: preset.id, type: 'button',
                        className: 'txp-mode' + (activeMode?.id === preset.id ? ' active' : ''),
                        'aria-pressed': activeMode?.id === preset.id,
                        onClick: () => applyMode(preset),
                      },
                      h('span', { className: 'txp-mode-name' }, preset.name + (activeMode?.id === preset.id ? ' ✓' : '')),
                      h('span', { className: 'txp-mode-desc' }, preset.desc),
                    )),
                  ),
                  h('p', { className: 'txp-note', style: { marginTop: '10px' } },
                    '模式同时设置每题时长、工具调用上限、每日时间预算和提醒阈值；时间到点只提醒收敛、不禁用工具；不改每日图片数、服务额度或 Key。',
                  ),
                ),
                h(
                  'section',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' },
                    h('h2', { className: 'txp-card-title' }, '每题限制'),
        h('span', { className: 'txp-muted' }, '时间预算到点只提醒尽快收敛、不禁用工具；工具次数填 0 表示不限次，不因固定次数提前收工'),
                  ),
                  h(
                    'div',
                    { className: 'txp-grid' },
                    h(NumField, {
                      label: '每题时长上限（分钟）', value: draft.perImageTimeMinutes, min: 1, max: 240, step: 1,
                      onChange: setField('perImageTimeMinutes'), hint: '开案到封案的墙钟时间；到点后只提醒尽快收敛，不禁用工具，也不应低质量交卷。',
                    }),
                    h(NumField, {
        label: '每题工具调用提醒上限（次，0=不限）', value: draft.toolCallLimit, min: 0, max: 500, step: 1,
        onChange: setField('toolCallLimit'), hint: '默认不限次，鼓励高强度推理；填正整数才作为可选预算硬上限。账本与配额查看不计次。',
                    }),
                  ),
                ),
                h(
                  'section',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' },
                    h('h2', { className: 'txp-card-title' }, '自定义补充提示词'),
                    h('span', { className: 'txp-muted' }, '可选 · 每次组装系统提示时动态附在末尾'),
                  ),
                  h('textarea', {
                    className: 'txp-input txp-prompt', rows: 5, maxLength: 4000,
                    value: draft.customPrompt ?? '',
                    placeholder: '例如：优先检查文字与道路标线；不确定时多查卫星图和地形；回答简洁，先给结论再列证据；避免只凭建筑风格判断……',
                    onChange: (event) => setField('customPrompt')(event.target.value),
                  }),
                  h('p', { className: 'txp-note', style: { marginTop: '7px' } },
                    (draft.customPrompt ?? '').length + ' / 4000 字。补充要求不能绕过预算上限、证据账本规则和事实真实性；修改保存后从下一条模型请求起生效。',
                  ),
                ),
                h(
                  'div',
                  { className: 'txp-foot', style: { alignItems: 'center' } },
                  h('button', { type: 'submit', className: 'txp-btn primary', disabled: saving || loading }, saving ? '保存中…' : '保存并立即生效'),
                  h('button', { type: 'button', className: 'txp-btn', onClick: reset, disabled: saving || loading }, '恢复为已保存值'),
                  h('button', { type: 'button', className: 'txp-btn', onClick: () => setShowAdvanced(true) }, '高级设置与用量'),
                ),
                h('p', { className: 'txp-note', style: { marginTop: '10px' } },
                  '时间与工具调用次数都是本地工具层限制；每题从开案（tuxun_ledger open_case 或首次外部配额）到封案计时计数。',
                ),
              )
            : h('div', { className: 'txp-card' }, h('span', { className: 'txp-muted' }, loading ? '正在读取参数…' : '没有可编辑的参数')),
        ),
      )
    }

    function ConfigPage({ onBack, backLabel = '← 返回会话' }) {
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
              h('h1', { className: 'txp-title' }, '图寻设置 · 高级设置'),
              h('p', { className: 'txp-sub' }, '调整每日图片任务、每日时间预算、闸门、各服务额度与可选的服务 Key；保存后立即写入本机配置，下一次工具调用生效。'),
            ),
            h(
              'div',
              { className: 'txp-actions' },
              typeof onBack === 'function' ? h('button', { type: 'button', className: 'txp-btn', onClick: onBack }, backLabel) : null,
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
                      h('span', { className: 'txp-muted' }, '仅提醒模型尽快收敛，不禁用工具、不拒绝 acquire；无需严格限时，也不要到点草率交卷。'),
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
                    h('h2', { className: 'txp-card-title' }, '服务开关与限制'),
                    h('span', { className: 'txp-muted' }, '地理实测不限次数；以图搜图和联网检索有每图硬上限'),
                  ),
                  h(
                    'div',
                    { className: 'txp-services' },
                    ...Object.entries(policy.services ?? {}).map(([name, cfg]) => {
                      const live = status?.services?.[name]
                      const unit = live?.unit || cfg.unit || '次'
                      const svcEnabled = draft.services?.[name]?.enabled !== false
                      const unlimited = live?.unlimited === true || ['geocode', 'satellite', 'satellite_key', 'road', 'terrain', 'terrain_key', 'streetview', 'streetview_key', 'other'].includes(name)
                      const hardCapped = live?.hardCapped === true || ['reverse_image', 'web_search'].includes(name)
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
                          '启用此服务（停用后该服务查询会被拒绝）',
                        ),
                        unlimited
                          ? h('div', { className: 'txp-svc-use' }, h('span', null, '不限次数 · 只登记用量，不设每日次数上限'))
                          : hardCapped
                            ? h('div', { className: 'txp-svc-use' }, h('span', null, '每图硬上限 ' + (live?.perImageLimit ?? '—') + ' ' + unit + '（不可调，不可追加）'))
                            : h(NumField, {
                                label: '每日上限（' + unit + '）', value: draft.services?.[name]?.dailyLimit ?? '',
                                min: 1, max: 100000000, step: 1, onChange: setServiceLimit(name), disabled: !svcEnabled,
                              }),
                        h('div', { className: 'txp-svc-use' },
                          h('span', null, svcEnabled
                            ? unlimited
                              ? '今日已登记 ' + (live?.usedToday ?? 0) + ' ' + unit + ' · 本图已登记 ' + (live?.usedByActiveImage ?? 0) + ' ' + unit
                              : hardCapped
                                ? '今日已登记 ' + (live?.usedToday ?? 0) + ' ' + unit + ' · 本图已用 ' + (live?.usedByActiveImage ?? 0) + ' / ' + (live?.perImageLimit ?? '—') + ' ' + unit
                                : '今天已用 ' + (live?.usedToday ?? 0) + ' / ' + (live?.dailyLimit ?? cfg.dailyLimit) + ' ' + unit + ' · 每图上限 ' + (live?.perImageLimit ?? '—')
                            : '已停用 · 保存后不会发起该服务查询；如需恢复勾选上方开关'),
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
                  '地理实测由工具自动登记、不限次数；以图搜图最多 2 次、联网搜索/抓取合计最多 6 次（每图，由工具层计量）。时间预算按开案到封案的墙钟累计，到点只提醒尽快收敛、不禁用工具；离开请封案；上游真实限流与计费仍以服务商为准。保存前会校验参数，非法值会被拒绝且不会覆盖旧文件。',
                ),
              )
            : h('div', { className: 'txp-card' }, h('span', { className: 'txp-muted' }, loading ? '正在读取参数…' : '没有可编辑的参数')),
        ),
      )
    }

    // ── 图寻地点图：无第三方地图库的轻量 Web Mercator 瓦片地图 ─────────────
    // 坐标统一 WGS-84；Esri World Street Map / World Imagery 免 Key，仅用于候选核对。
    // 纯地图模式：暖砂底色、低清瓦片垫底、整数级即时缩放。
    const TILE_SOURCES = {
      street: {
        label: '街道', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      },
      satellite: {
        label: '卫星', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      },
    }
    const MAP_COLORS = { supported: '#4f8a63', uncertain: '#bd8538', rejected: '#8d918b', '候选': '#c9684f', open: '#c9684f' }
    const MAP_PAPER = '#f1ece2'
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

    function tileUrl(template, z, x, y) {
      return template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
    }
    function mapProject(lon, lat, z) {
      const n = 256 * (2 ** z)
      const safeLat = clamp(lat, -85.05112878, 85.05112878)
      const sin = Math.sin(safeLat * Math.PI / 180)
      return { x: (lon + 180) / 360 * n, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n }
    }
    function fitMapView(points) {
      if (!points.length) return { lon: 0, lat: 20, zoom: 2 }
      if (points.length === 1) return { lon: points[0].lon, lat: points[0].lat, zoom: 11 }
      const lats = points.map(p => p.lat), lons = points.map(p => p.lon)
      const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLon = Math.min(...lons), maxLon = Math.max(...lons)
      const latSpan = Math.max(0.02, maxLat - minLat), lonSpan = Math.max(0.02, maxLon - minLon)
      const byLat = Math.log2(140 / latSpan), byLon = Math.log2(300 / lonSpan)
      return { lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2, zoom: clamp(Math.floor(Math.min(byLat, byLon)), 1, 13) }
    }
    function mapTiles(view, size, source, zLayer) {
      const template = TILE_SOURCES[source].url
      const n = 2 ** zLayer
      const center = mapProject(view.lon, view.lat, zLayer)
      const scale = 2 ** (view.zoom - zLayer)
      const halfW = size.w / (2 * scale) + 1, halfH = size.h / (2 * scale) + 1
      const tiles = []
      const minTx = Math.floor((center.x - halfW) / 256), maxTx = Math.floor((center.x + halfW) / 256)
      const minTy = Math.floor((center.y - halfH) / 256), maxTy = Math.floor((center.y + halfH) / 256)
      for (let tx = minTx; tx <= maxTx; tx++) {
        for (let ty = minTy; ty <= maxTy; ty++) {
          if (ty < 0 || ty >= n) continue
          const wrapped = ((tx % n) + n) % n
          tiles.push({ tx, ty, url: tileUrl(template, zLayer, wrapped, ty), viewX: size.w / 2 + (tx * 256 - center.x) * scale, viewY: size.h / 2 + (ty * 256 - center.y) * scale, side: 256 * scale + 0.55 })
        }
      }
      return { z: zLayer, scale, tiles }
    }
    function mapUnproject(px, py, z) {
      const n = 256 * (2 ** z)
      const lon = px / n * 360 - 180
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * py / n))) * 180 / Math.PI
      return { lon: ((lon + 540) % 360) - 180, lat: clamp(lat, -85.05112878, 85.05112878) }
    }
    function roundGeo(v) { return Math.round(v * 100000) / 100000 }
    function screenToGeo(clientX, clientY, cam, rect, size) {
      const center = mapProject(cam.lon, cam.lat, cam.zoom)
      const px = center.x + (clientX - rect.left - size.w / 2)
      const py = center.y + (clientY - rect.top - size.h / 2)
      const p = mapUnproject(px, py, cam.zoom)
      return { lon: roundGeo(p.lon), lat: roundGeo(p.lat) }
    }
    function geoDistanceMeters(a, b) {
      const rad = Math.PI / 180
      const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
      return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)))
    }
    function formatDistance(meters) {
      if (!Number.isFinite(meters)) return '—'
      if (meters < 1000) return Math.round(meters) + ' m'
      return (meters / 1000).toFixed(meters < 10000 ? 2 : 1) + ' km'
    }
    // 以屏幕上的 (ax,ay) 为锚点缩放：该点下的地理坐标在缩放过程中保持在同一像素位置。
    function zoomAround(view, targetZoom, ax, ay, size) {
      const nextZoom = clamp(targetZoom, 1, 18)
      const ratio = 2 ** (nextZoom - view.zoom)
      const center = mapProject(view.lon, view.lat, view.zoom)
      const ox = ax - size.w / 2, oy = ay - size.h / 2
      const worldX = center.x + ox, worldY = center.y + oy
      const next = mapUnproject(worldX * ratio - ox, worldY * ratio - oy, nextZoom)
      return { lon: next.lon, lat: next.lat, zoom: nextZoom }
    }

    function fetchMapSnapshot(sessionId) {
      const sid = String(sessionId ?? '').trim()
      const url = sid ? `${MAP_ENDPOINT}?sessionId=${encodeURIComponent(sid)}` : MAP_ENDPOINT
      return fetch(requestUrl(url), { credentials: 'same-origin', cache: 'no-store' }).then(async response => {
        const body = await response.json().catch(() => ({}))
        if (!response.ok || body.ok === false) throw new Error(body.error || ('HTTP ' + response.status))
        return body
      })
    }
    function useMapSnapshot(intervalMs, sessionId) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState('')
      const [, setLoading] = useState(true)
      const refresh = useCallback(async () => {
        if (!sessionId) { setSnapshot(null); setError(''); return null }
        try {
          const body = await fetchMapSnapshot(sessionId)
          setSnapshot(body)
          setError('')
          return body
        } catch (err) {
          setError(String(err?.message ?? err))
          return null
        } finally { setLoading(false) }
      }, [sessionId])
      useEffect(() => {
        setSnapshot(null)
        refresh()
        const timer = setInterval(refresh, intervalMs)
        return () => clearInterval(timer)
      }, [refresh, intervalMs])
      return { snapshot, error, refresh }
    }

    function GeoMap({ snapshot, onRefresh, sessionId }) {
      const basePoints = useMemo(() => (snapshot?.current?.hypotheses ?? []).filter(h =>
        typeof h.lat === 'number' && typeof h.lon === 'number' && Number.isFinite(h.lat) && Number.isFinite(h.lon),
      ), [snapshot])
      const [overrides, setOverrides] = useState({})
      const points = useMemo(() => basePoints.map(p => overrides[p.id] ? { ...p, lat: overrides[p.id].lat, lon: overrides[p.id].lon, _pending: true } : p), [basePoints, overrides])
      // 仅“案件或候选集合”变化时自动适配视野；轮询/拖动修正单个坐标不重置用户的缩放和选中。
      const fitKey = String(sessionId ?? '') + '|' + (snapshot?.current?.id ?? '') + '|' + basePoints.map(p => p.id).join(',')
      const [view, setView] = useState(() => fitMapView(points))
      const [source, setSource] = useState('street')
      const [selected, setSelected] = useState(null)
      const [size, setSize] = useState({ w: 360, h: 420 })
      const [dragging, setDragging] = useState(false)
      const [settled, setSettled] = useState(null)
      const [measure, setMeasure] = useState(null)
      const [saveError, setSaveError] = useState('')
      const [savingId, setSavingId] = useState(null)
      const [copied, setCopied] = useState('')
      const hostRef = useRef(null)
      const planeRef = useRef(null)
      const markerRefs = useRef(new Map())
      const measureRefs = useRef({ line: null, a: null, b: null, label: null })
      const measureRef = useRef(null)
      measureRef.current = measure
      const drag = useRef(null)
      const fitted = useRef('')
      const camRef = useRef(view)
      const animRef = useRef(null)
      const pointsRef = useRef(points)
      const basePointsRef = useRef(basePoints)
      const snapshotRef = useRef(snapshot)
      const sizeRef = useRef(size)
      const [ruler, setRuler] = useState(false)
      const onRefreshRef = useRef(onRefresh)
      pointsRef.current = points
      basePointsRef.current = basePoints
      snapshotRef.current = snapshot
      sizeRef.current = size
      onRefreshRef.current = onRefresh

      useEffect(() => {
        if (!hostRef.current || typeof ResizeObserver === 'undefined') return undefined
        const ro = new ResizeObserver(entries => {
          const box = entries[0]?.contentRect
          if (box && box.width > 10 && box.height > 10) setSize({ w: Math.round(box.width), h: Math.round(box.height) })
        })
        ro.observe(hostRef.current)
        return () => ro.disconnect()
      }, [])
      useEffect(() => {
        if (fitted.current === fitKey || !basePoints.length) return
        fitted.current = fitKey
        if (animRef.current?.raf) cancelAnimationFrame(animRef.current.raf)
        animRef.current = null
        drag.current = null
        setDragging(false)
        setOverrides({})
        setSaveError('')
        const next = fitMapView(basePoints)
        camRef.current = next
        setView(next)
        setSelected(null)
      }, [fitKey])
      // 保存成功且新快照已带服务器坐标后，撤掉本地乐观覆盖，避免界面短暂回跳。
      useEffect(() => {
        setOverrides(prev => {
          const ids = Object.keys(prev)
          if (!ids.length) return prev
          const next = { ...prev }
          let changed = false
          for (const id of ids) {
            const p = basePoints.find(item => item.id === id)
            if (p && Math.abs(p.lat - prev[id].lat) < 0.0000002 && Math.abs(p.lon - prev[id].lon) < 0.0000002) {
              delete next[id]
              changed = true
            }
          }
          return changed ? next : prev
        })
      }, [basePoints])
      useEffect(() => { if (selected && !points.some(p => p.id === selected)) setSelected(null) }, [points, selected])
      useEffect(() => () => {
        if (animRef.current?.raf) cancelAnimationFrame(animRef.current.raf)
        animRef.current = null
      }, [])

      const zoom = clamp(view.zoom, 1, 18)
      // 瓦片只用整数层；连续的小数缩放由 GPU transform 完成，不触发 React 逐帧重绘。
      const zInt = clamp(Math.round(zoom), 1, 18)
      const zLow = Math.min(zInt, 2)
      const currentLayer = useMemo(
        () => mapTiles({ ...view, zoom }, size, source, zInt),
        [view.lon, view.lat, zoom, size.w, size.h, source, zInt],
      )
      const layerKey = source + '|' + zInt + '|' + currentLayer.tiles.map(t => t.tx + ',' + t.ty).join(';')
      // 正在换层/平移补瓦时，旧层可能覆盖不全：缩略层只在这段过渡期垫底，新层稳定后立即撤掉。
      const lowLayer = useMemo(
        () => (zLow !== zInt && (!settled || settled.source !== source || settled.key !== layerKey) ? mapTiles({ ...view, zoom }, size, source, zLow) : null),
        [view.lon, view.lat, zoom, size.w, size.h, source, zLow, zInt, settled, layerKey],
      )
      // 新层级完全加载前，保留上一张已加载的地图层作为替身；仅在冷启动/换图源时加载最粗的世界缩略图。
      useEffect(() => {
        let cancelled = false
        const urls = currentLayer.tiles.map(t => t.url)
        if (!urls.length) return undefined
        Promise.all(urls.map(url => new Promise(resolve => {
          const img = new Image()
          img.onload = () => {
            // 等解码完成后再撤掉旧层，避免新瓦片"已加载但还没画出来"的瞬间空白。
            if (typeof img.decode === 'function') img.decode().then(() => resolve(true), () => resolve(true))
            else resolve(true)
          }
          img.onerror = () => resolve(false)
          img.src = url
        }))).then(results => {
          if (cancelled || !results.every(Boolean)) return
          setSettled({ key: layerKey, source, z: zInt, tiles: currentLayer.tiles })
        })
        return () => { cancelled = true }
      }, [layerKey])
      // React 已把最终视角的瓦片/图钉提交到 DOM 后、浏览器绘制前，才把临时 GPU transform 归零。
      // 不能在 tick 里先归零：那样 setView 尚未提交时会闪回旧视角一帧。
      useLayoutEffect(() => {
        if (planeRef.current) planeRef.current.style.transform = 'none'
      }, [view])

      // 逐帧只改 DOM：plane 用 translate3d + scale 做 GPU 合成，标记按当前小数 zoom 重新投影。
      // 这样连续缩放不会每帧重算/重挂载瓦片，也不会卡在整数层之间一跳一跳。
      const drawMeasure = (cam, m = measureRef.current) => {
        const refs = measureRefs.current
        if (!m || !refs.line) return
        const c = mapProject(cam.lon, cam.lat, cam.zoom)
        const project = p => {
          const pos = mapProject(p.lon, p.lat, cam.zoom)
          return [size.w / 2 + pos.x - c.x, size.h / 2 + pos.y - c.y]
        }
        const [ax, ay] = project(m.a), [bx, by] = project(m.b)
        refs.line.setAttribute('x1', ax); refs.line.setAttribute('y1', ay)
        refs.line.setAttribute('x2', bx); refs.line.setAttribute('y2', by)
        refs.a?.setAttribute('cx', ax); refs.a?.setAttribute('cy', ay)
        refs.b?.setAttribute('cx', bx); refs.b?.setAttribute('cy', by)
        if (refs.label) {
          refs.label.style.left = ((ax + bx) / 2) + 'px'
          refs.label.style.top = ((ay + by) / 2) + 'px'
        }
      }
      const paintCamera = cam => {
        const plane = planeRef.current
        if (plane) {
          const ratio = 2 ** (cam.zoom - view.zoom)
          const base = mapProject(view.lon, view.lat, 0)
          const now = mapProject(cam.lon, cam.lat, 0)
          const pixels = 2 ** cam.zoom
          const tx = size.w / 2 * (1 - ratio) + (base.x - now.x) * pixels
          const ty = size.h / 2 * (1 - ratio) + (base.y - now.y) * pixels
          plane.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`
        }
        const c = mapProject(cam.lon, cam.lat, cam.zoom)
        for (const p of pointsRef.current) {
          const el = markerRefs.current.get(p.id)
          if (!el) continue
          const pos = mapProject(p.lon, p.lat, cam.zoom)
          el.style.left = (size.w / 2 + pos.x - c.x) + 'px'
          el.style.top = (size.h / 2 + pos.y - c.y) + 'px'
        }
        drawMeasure(cam)
      }
      const stopZoom = () => {
        const a = animRef.current
        if (!a) return false
        if (a.raf) cancelAnimationFrame(a.raf)
        animRef.current = null
        return true
      }
      // 指数趋近目标 zoom；鼠标移动/连续滚轮只改同一个 goal，不重启动画、不排队。
      const tickZoom = now => {
        const a = animRef.current
        if (!a) return
        const cur = camRef.current
        const diff = a.goal - cur.zoom
        if (Math.abs(diff) < 0.002) {
          const final = zoomAround(cur, a.goal, a.ax, a.ay, size)
          animRef.current = null
          camRef.current = final
          setView(final)
          return
        }
        const dt = Math.min(48, Math.max(8, now - (a.last || now)))
        a.last = now
        const nextZoom = cur.zoom + diff * (1 - Math.exp(-dt / 70))
        const next = zoomAround(cur, nextZoom, a.ax, a.ay, size)
        camRef.current = next
        paintCamera(next)
        a.raf = requestAnimationFrame(tickZoom)
      }
      const animateZoomTo = (goal, ax, ay) => {
        const a = animRef.current
        if (a) {
          a.goal = goal
          a.ax = ax
          a.ay = ay
          return
        }
        animRef.current = { goal, ax, ay, raf: 0, last: performance.now() }
        animRef.current.raf = requestAnimationFrame(tickZoom)
      }
      const zoomBy = delta => {
        const base = animRef.current ? animRef.current.goal : camRef.current.zoom
        const goal = clamp(base + delta, 1, 18)
        if (Math.abs(goal - base) < 1e-6) return
        animateZoomTo(goal, size.w / 2, size.h / 2)
      }
      const panBy = (dx, dy) => {
        const prev = camRef.current
        const world = 256 * (2 ** prev.zoom)
        // dx/dy 是指针位移。往右拖要让内容右移，因此相机中心经度减小；往下拖中心纬度增大。
        let lon = prev.lon - dx / world * 360
        if (lon > 180) lon -= 360
        if (lon < -180) lon += 360
        const lat = clamp(prev.lat + dy / world * 360 * Math.cos(prev.lat * Math.PI / 180), -82, 82)
        const next = { ...prev, lon, lat }
        camRef.current = next
        setView(next)
      }
      const savePin = async (id, target, previous) => {
        const caseId = snapshotRef.current?.current?.id
        if (!caseId) {
          setOverrides(prev => { const next = { ...prev }; delete next[id]; return next })
          setSaveError('没有可保存的候选案件，已撤销这次拖动')
          return
        }
        setSavingId(id)
        setSaveError('')
        try {
          const sid = String(sessionId ?? '').trim()
          const response = await fetch(requestUrl(sid ? `${MAP_ENDPOINT}?sessionId=${encodeURIComponent(sid)}` : MAP_ENDPOINT), {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'move_hypothesis', caseId, hypothesisId: id, lat: target.lat, lon: target.lon, sessionId: sid }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || ('HTTP ' + response.status))
          // 保留乐观位置，直到下一次快照确实带回同一坐标；网络刷新失败也不会先跳回旧点。
          await onRefreshRef.current?.()
        } catch (err) {
          setOverrides(prev => {
            if (!prev[id]) return prev
            const next = { ...prev }; delete next[id]
            return next
          })
          // 若拖动的是已有未落盘覆盖，恢复进入本次拖动前的位置更接近服务器真实状态。
          if (previous) setOverrides(prev => ({ ...prev, [id]: previous }))
          setSaveError('坐标未保存：' + String(err?.message ?? err))
        } finally { setSavingId(null) }
      }
      const endDrag = (cancelled = false) => {
        const d = drag.current
        drag.current = null
        setDragging(false)
        if (!d) return
        if (d.mode === 'measure') {
          if (cancelled) setMeasure(d.prev ?? null)
          return
        }
        if (d.mode !== 'pin') return
        if (cancelled) {
          setOverrides(prev => {
            if (!prev[d.id]) return prev
            const next = { ...prev }
            if (d.previous) next[d.id] = d.previous
            else delete next[d.id]
            return next
          })
          return
        }
        const target = d.target
        if (!d.moved || !target) {
          setOverrides(prev => {
            if (!d.previous && prev[d.id]) {
              const next = { ...prev }; delete next[d.id]
              return next
            }
            return prev
          })
          return
        }
        const unchanged = Math.abs(target.lat - d.orig.lat) < 0.0000002 && Math.abs(target.lon - d.orig.lon) < 0.0000002
        if (unchanged) {
          setOverrides(prev => {
            if (!prev[d.id]) return prev
            const next = { ...prev }
            if (d.previous) next[d.id] = d.previous
            else delete next[d.id]
            return next
          })
          return
        }
        savePin(d.id, target, d.previous)
      }
      const paintLayer = (layer, kind) => layer.tiles.map(t => h('img', {
        key: kind + ':' + layer.z + ':' + t.tx + ':' + t.ty + ':' + source,
        src: t.url, alt: '', draggable: false, decoding: 'async',
        style: {
          position: 'absolute', left: t.viewX, top: t.viewY, width: t.side, height: t.side,
          pointerEvents: 'none', userSelect: 'none', imageRendering: 'auto',
        },
      }))
      // zoom 变化后旧层按当前中心/比例静态重投影作为占位，新层加载完再替换。
      const paintSettled = layer => {
        const center = mapProject(view.lon, view.lat, layer.z)
        const s = 2 ** (zoom - layer.z)
        const side = 256 * s + 0.55
        return layer.tiles.map(t => h('img', {
          key: 'settled:' + layer.key + ':' + t.tx + ':' + t.ty,
          src: t.url, alt: '', draggable: false, decoding: 'async',
          style: {
            position: 'absolute', left: size.w / 2 + (t.tx * 256 - center.x) * s, top: size.h / 2 + (t.ty * 256 - center.y) * s,
            width: side, height: side, pointerEvents: 'none', userSelect: 'none', imageRendering: 'auto',
          },
        }))
      }
      const activeCenter = mapProject(view.lon, view.lat, zoom)
      const selectedPoint = points.find(p => p.id === selected) ?? null
      const projectScreen = p => {
        const pos = mapProject(p.lon, p.lat, view.zoom)
        return [size.w / 2 + pos.x - activeCenter.x, size.h / 2 + pos.y - activeCenter.y]
      }
      const measureA = measure ? projectScreen(measure.a) : null
      const measureB = measure ? projectScreen(measure.b) : null
      const measureText = measure ? formatDistance(geoDistanceMeters(measure.a, measure.b)) : ''
      const copyCoords = () => {
        if (!selectedPoint || !navigator.clipboard?.writeText) return
        navigator.clipboard.writeText(selectedPoint.lat.toFixed(5) + ', ' + selectedPoint.lon.toFixed(5)).then(() => {
          setCopied(selectedPoint.id)
          setTimeout(() => setCopied(''), 1200)
        }).catch(() => {})
      }
      const ctrl = {
        width: 32, height: 32, borderRadius: 7, border: '1px solid rgba(70,62,48,.14)',
        background: 'rgba(253,251,247,.93)', color: '#3d392f', cursor: 'pointer', fontSize: 18, lineHeight: '30px',
        textAlign: 'center', padding: 0, boxShadow: '0 1px 2px rgba(45,38,25,.14), 0 4px 12px rgba(45,38,25,.09)',
      }
      const cardBtn = {
        border: '1px solid rgba(70,62,48,.18)', background: '#f7f2e8', color: '#4d4538',
        borderRadius: 6, padding: '4px 8px', cursor: 'pointer', fontSize: 11, fontWeight: 550,
      }
      return h('div', {
        ref: hostRef,
        style: {
          position: 'relative', overflow: 'hidden', width: '100%', height: '100%', flex: '1 1 auto', minHeight: 0,
          background: MAP_PAPER, touchAction: 'none', userSelect: 'none',
          cursor: dragging && drag.current?.mode !== 'measure' ? 'grabbing' : (ruler || dragging) ? 'crosshair' : 'grab',
          WebkitUserSelect: 'none', fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        },
        onPointerDown: event => {
          if (event.button !== 0 || event.target?.closest?.('button')) return
          if (stopZoom()) setView(camRef.current)
          try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
          if (event.shiftKey || ruler) {
            const rect = hostRef.current?.getBoundingClientRect()
            if (!rect) return
            const anchor = screenToGeo(event.clientX, event.clientY, camRef.current, rect, size)
            drag.current = { mode: 'measure', anchor, prev: measureRef.current }
            setMeasure({ a: anchor, b: anchor })
          } else {
            drag.current = { mode: 'pan', x: event.clientX, y: event.clientY }
          }
          setDragging(true)
        },
        onPointerMove: event => {
          const d = drag.current
          if (!d) return
          if (d.mode === 'pan') {
            // 手指/鼠标往右拖，地图跟手往右走：位移与指针同号。
            const dx = event.clientX - d.x
            const dy = event.clientY - d.y
            drag.current = { mode: 'pan', x: event.clientX, y: event.clientY }
            panBy(dx, dy)
            return
          }
          const rect = hostRef.current?.getBoundingClientRect()
          if (!rect) return
          if (d.mode === 'measure') {
            const b = screenToGeo(event.clientX, event.clientY, camRef.current, rect, size)
            setMeasure({ a: d.anchor, b })
            return
          }
          if (d.mode === 'pin') {
            if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 3) return
            d.moved = true
            const target = screenToGeo(event.clientX, event.clientY, camRef.current, rect, size)
            d.target = target
            setOverrides(prev => ({ ...prev, [d.id]: target }))
          }
        },
        onPointerUp: () => endDrag(false),
        onPointerCancel: () => endDrag(true),
        onLostPointerCapture: () => { if (drag.current) endDrag(true) },
        onWheel: event => {
          event.preventDefault()
          const rect = hostRef.current?.getBoundingClientRect()
          if (!rect) return
          const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1
          const dy = event.deltaY * unit
          if (Math.abs(dy) < 0.05) return
          // 触控板捏合会带 ctrlKey 且 deltaY 很小，给更高灵敏度；普通滚轮一格约 0.3 级。
          const goalNow = animRef.current ? animRef.current.goal : camRef.current.zoom
          const goal = clamp(goalNow - dy * (event.ctrlKey ? 0.012 : 0.003), 1, 18)
          if (Math.abs(goal - goalNow) < 1e-6) return
          animateZoomTo(goal, clamp(event.clientX - rect.left, 0, size.w), clamp(event.clientY - rect.top, 0, size.h))
        },
      },
        h('div', {
          ref: planeRef,
          style: {
            position: 'absolute', left: 0, top: 0, width: '100%', height: '100%',
            transformOrigin: '0 0', willChange: 'transform', pointerEvents: 'none',
          },
        },
          ...(lowLayer ? paintLayer(lowLayer, 'low') : []),
          ...(settled && settled.source === source && settled.key !== layerKey ? paintSettled(settled) : []),
          ...paintLayer(currentLayer, 'live'),
        ),
        measure ? h('svg', {
          width: size.w, height: size.h, viewBox: '0 0 ' + size.w + ' ' + size.h,
          style: { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 3, overflow: 'visible' },
        },
          h('line', {
            ref: el => { measureRefs.current.line = el },
            x1: measureA[0], y1: measureA[1], x2: measureB[0], y2: measureB[1],
            stroke: '#3f372b', strokeWidth: 2, strokeDasharray: '6 4', strokeLinecap: 'round',
          }),
          h('circle', { ref: el => { measureRefs.current.a = el }, cx: measureA[0], cy: measureA[1], r: 4, fill: '#fffaf2', stroke: '#3f372b', strokeWidth: 2 }),
          h('circle', { ref: el => { measureRefs.current.b = el }, cx: measureB[0], cy: measureB[1], r: 4, fill: '#fffaf2', stroke: '#3f372b', strokeWidth: 2 }),
        ) : null,
        measure ? h('div', {
          ref: el => { measureRefs.current.label = el },
          style: {
            position: 'absolute', left: (measureA[0] + measureB[0]) / 2, top: (measureA[1] + measureB[1]) / 2,
            transform: 'translate(-50%, -50%)', zIndex: 7, pointerEvents: 'none',
            background: 'rgba(47,43,34,.9)', color: '#fffaf2', fontSize: 11, fontWeight: 600,
            padding: '3px 7px', borderRadius: 6, whiteSpace: 'nowrap', boxShadow: '0 2px 6px rgba(20,16,10,.22)',
          },
        }, '直线 ' + measureText) : null,
        ...points.map((p, index) => {
          const pos = mapProject(p.lon, p.lat, zoom)
          const sx = size.w / 2 + pos.x - activeCenter.x, sy = size.h / 2 + pos.y - activeCenter.y
          const color = MAP_COLORS[p.status] || MAP_COLORS['候选']
          const isSelected = p.id === selected
          const side = isSelected ? 26 : 22
          return h('button', {
            key: p.id, type: 'button', title: (index + 1) + '. ' + p.label + ' · ' + p.status + ' · 可拖动修正位置',
            ref: el => { if (el) markerRefs.current.set(p.id, el); else markerRefs.current.delete(p.id) },
            onPointerDown: event => {
              if (event.button !== 0) return
              event.stopPropagation()
              if (stopZoom()) setView(camRef.current)
              try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
              drag.current = {
                mode: 'pin', id: p.id, x: event.clientX, y: event.clientY, moved: false,
                orig: { lat: p.lat, lon: p.lon }, previous: overrides[p.id] ?? null, target: { lat: p.lat, lon: p.lon },
              }
              setSelected(p.id)
              setDragging(true)
            },
            onClick: event => { event.stopPropagation(); setSelected(p.id) },
            style: {
              position: 'absolute', left: sx, top: sy, transform: 'translate(-50%, -50%)',
              width: side, height: side, padding: 0, borderRadius: '50%', border: '2px solid rgba(255,252,244,.96)',
              background: color, color: '#fffaf2', fontWeight: 650, fontSize: 11, zIndex: 5,
              cursor: savingId === p.id ? 'progress' : p._pending ? 'grabbing' : 'grab',
              opacity: savingId === p.id ? 0.72 : 1,
              boxShadow: isSelected ? '0 0 0 2px rgba(47,43,34,.62), 0 3px 8px rgba(30,25,18,.35)' : '0 1px 4px rgba(30,25,18,.38)',
              transition: 'width .16s ease, height .16s ease, box-shadow .16s ease, background .2s ease, opacity .16s ease',
              display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
            },
          }, String(index + 1))
        }),
        h('div', { style: { position: 'absolute', right: 10, top: 10, display: 'flex', flexDirection: 'column', gap: 6 } },
          h('button', { type: 'button', style: ctrl, title: '放大', 'aria-label': '放大', onClick: () => zoomBy(1) }, '+'),
          h('button', { type: 'button', style: ctrl, title: '缩小', 'aria-label': '缩小', onClick: () => zoomBy(-1) }, '−'),
          h('button', {
            type: 'button', style: { ...ctrl, fontSize: 15 }, title: '适配全部候选', 'aria-label': '适配全部候选',
            onClick: () => {
              stopZoom()
              if (points.length) {
                const next = fitMapView(points)
                fitted.current = fitKey
                camRef.current = next
                setView(next)
              }
            },
          }, '⤢'),
          h('button', {
            type: 'button', title: '测距：点击后在地图上拖动；也可随时按住 Shift 拖动',
            'aria-label': '测距', 'aria-pressed': ruler,
            onClick: () => setRuler(value => !value),
            style: { ...ctrl, fontSize: 15, background: ruler ? '#5c5345' : 'rgba(253,251,247,.93)', color: ruler ? '#fffaf2' : '#3d392f' },
          }, '↔'),
        ),
        h('div', {
          style: {
            position: 'absolute', left: 10, top: 10, display: 'flex', gap: 2, padding: 2, borderRadius: 8,
            background: 'rgba(253,251,247,.88)', border: '1px solid rgba(70,62,48,.12)',
            boxShadow: '0 1px 2px rgba(45,38,25,.12)',
          },
        }, ...Object.entries(TILE_SOURCES).map(([key, item]) => h('button', {
          key, type: 'button', onClick: () => setSource(key),
          style: {
            border: 0, height: 26, padding: '0 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 500,
            color: source === key ? '#fffaf2' : '#6a6255', background: source === key ? '#5c5345' : 'transparent',
            transition: 'background .16s ease, color .16s ease',
          },
        }, item.label))),
        saveError ? h('div', {
          title: '点击关闭', onClick: () => setSaveError(''),
          style: {
            position: 'absolute', left: 10, right: 54, top: 48, zIndex: 11, padding: '7px 9px', borderRadius: 7,
            background: 'rgba(126,54,40,.94)', color: '#fffaf2', fontSize: 11, lineHeight: 1.45, cursor: 'pointer',
            boxShadow: '0 3px 10px rgba(42,25,18,.24)',
          },
        }, saveError) : null,
        measure ? h('div', {
          style: {
            position: 'absolute', left: 10, top: 48, zIndex: 6, display: 'flex', alignItems: 'center', gap: 6,
            padding: '4px 7px', borderRadius: 7, background: 'rgba(253,251,247,.93)', border: '1px solid rgba(70,62,48,.12)',
            color: '#554c3f', fontSize: 11, boxShadow: '0 1px 4px rgba(45,38,25,.12)',
          },
        },
          h('span', null, '测距 ' + measureText + '（大圆直线）'),
          h('button', { type: 'button', style: { ...cardBtn, padding: '2px 6px' }, onClick: () => setMeasure(null) }, '清除'),
        ) : null,
        selectedPoint ? h('div', {
          style: {
            position: 'absolute', left: 10, right: 10, bottom: 24, zIndex: 12, padding: '10px 12px',
            background: 'rgba(253,251,247,.97)', border: '1px solid rgba(70,62,48,.14)', borderRadius: 10,
            boxShadow: '0 4px 18px rgba(45,38,25,.2)', color: '#39332a', fontSize: 12, cursor: 'default',
            maxHeight: '46%', overflow: 'auto', boxSizing: 'border-box',
          },
          onPointerDown: event => event.stopPropagation(),
          onWheel: event => event.stopPropagation(),
        },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
            h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
              h('div', { style: { fontWeight: 700, fontSize: 13, lineHeight: 1.4, wordBreak: 'break-word' } }, selectedPoint.label),
              h('div', { style: { marginTop: 3, fontSize: 11, color: '#776d5d', lineHeight: 1.45 } },
                '候选 ' + selectedPoint.status + ' · 覆盖 ' + selectedPoint.coverage + ' · 把握度 ' + (selectedPoint.confidence == null ? '未填' : selectedPoint.confidence + '%')),
            ),
            h('button', {
              type: 'button', title: '关闭候选详情', 'aria-label': '关闭候选详情', onClick: () => setSelected(null),
              style: { border: 0, background: 'transparent', color: '#7c7364', cursor: 'pointer', fontSize: 18, lineHeight: '18px', padding: '0 2px' },
            }, '×'),
          ),
          h('div', { style: { marginTop: 7, fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 11, color: '#4e463a', wordBreak: 'break-all' } },
            selectedPoint.lat.toFixed(5) + ', ' + selectedPoint.lon.toFixed(5)),
          selectedPoint.note ? h('div', { style: { marginTop: 6, lineHeight: 1.55, color: '#514a3f', wordBreak: 'break-word' } }, selectedPoint.note) : null,
          h('div', { style: { marginTop: 7, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11 } },
            h('span', { style: { color: '#3f7651', fontWeight: 650 } }, '支持 ' + selectedPoint.supports),
            h('span', { style: { color: '#9a5347', fontWeight: 650 } }, '反证 ' + selectedPoint.rejects),
            savingId === selectedPoint.id
              ? h('span', { style: { color: '#8a662c' } }, '正在保存坐标…')
              : selectedPoint._pending
                ? h('span', { style: { color: '#8a662c' } }, '已移动，等待服务器确认')
                : h('span', { style: { color: '#7c7466' } }, '拖动图钉可手动修正坐标'),
          ),
          h('div', { style: { marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' } },
            h('button', { type: 'button', style: cardBtn, onClick: copyCoords }, copied === selectedPoint.id ? '已复制' : '复制坐标'),
            h('button', {
              type: 'button', style: cardBtn,
              onClick: () => {
                stopZoom()
                const next = { lon: selectedPoint.lon, lat: selectedPoint.lat, zoom: Math.max(camRef.current.zoom, 15) }
                camRef.current = next
                setView(next)
              },
            }, '放大到此处'),
          ),
        ) : null,
        h('div', {
          style: {
            position: 'absolute', left: 6, bottom: 4, padding: '0 4px', borderRadius: 3, pointerEvents: 'none',
            fontSize: 9, lineHeight: '13px', color: 'rgba(58,52,43,.62)', background: 'rgba(250,247,240,.72)',
          },
        }, '© Esri'),
      )
    }

    // 右侧栏只渲染地图本身：不显示标题、结论、图例、说明或选中文本。
    function MapSidebar({ ctx }) {
      const sessionId = activeSessionId(ctx)
      const state = useMapSnapshot(3000, sessionId)
      return h('div', {
        style: { height: '100%', width: '100%', display: 'flex', overflow: 'hidden', background: MAP_PAPER },
      }, h(GeoMap, { snapshot: state.snapshot, onRefresh: state.refresh, sessionId }))
    }

    function apply(ctx) {
      const slots = ctx.get ? ctx.get('slots') : undefined
      if (!slots) return
      const back = () => {
        try { ctx.get('layout')?.selectPanel(null) } catch {}
      }
      slots.inject('sidebar.panellist', () => {
        if (!isTuxunSession(ctx)) return null
        return slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: '图寻设置' }, PanelIcon)
      })
      slots.inject('main', () => {
        if (!isTuxunSession(ctx)) return null
        return slots.register({ name: 'main', key: PANEL_ID }, () => h(SimpleConfigPage, { onBack: back }))
      })
      // 右侧栏第一个 Tab：在右栏默认引导页中提供「图寻地点图」入口，可停靠并自动刷新。
      const tabs = ctx.get ? ctx.get('sidebarRightTabs') : undefined
      if (tabs?.register) {
        const registerTab = () => {
          let disposeTab = null
          let composedChecked = ''
          const syncTab = () => {
            const sid = activeSessionId(ctx)
            let active = isTuxunPreset(ctx, sid)
            if (!active && sid && composedChecked !== sid) {
              composedChecked = sid
              try {
                const pending = ctx.remote?.agentPresets?.composed?.(sid)
                if (pending && typeof pending.then === 'function') {
                  pending.then(result => {
                    if (activeSessionId(ctx) !== sid) return
                    if (result?.ok && matchesTuxunPreset(result.value)) syncTab()
                  }).catch(() => {})
                }
              } catch { /* 远端不可用时按投影判断 */ }
            }
            if (active && !disposeTab) {
              disposeTab = tabs.register({
                id: MAP_TAB_ID,
                kind: MAP_KIND,
                title: () => '图寻地点图',
                // sidebarRightTabs.register 接受的是 guide 条目数组（每项必须有 id），
                // 单个对象会在 new Set(entries.map(...)) 处抛 TypeError。
                guide: [{
                  id: 'dsh-tuxun-knowledge.map',
                  order: 20,
                  title: () => '图寻地点图',
                  description: () => '把证据账本里的候选地点按坐标打在地图上，随定位更新',
                }],
              })
            } else if (!active && disposeTab) {
              const dispose = disposeTab
              disposeTab = null
              dispose()
            }
          }
          const stops = []
          const uiSession = ctx.get?.('uiSession')
          if (uiSession?.adapter?.current?.subscribe) {
            stops.push(uiSession.adapter.current.subscribe(() => syncTab(false)))
          }
          const sessions = ctx.get?.('sessions')
          if (sessions?.subscribe) stops.push(sessions.subscribe(() => syncTab(false)))
          syncTab(false)
          return () => {
            for (const stop of stops) { try { stop() } catch {} }
            if (disposeTab) { try { disposeTab() } catch {} }
          }
        }
        if (typeof ctx.effect === 'function') ctx.effect(registerTab, 'tuxun-map.tab')
        else registerTab()
        slots.inject('sidebar.right.pane.tab', () => {
          if (!isTuxunSession(ctx)) return null
          return slots.register({ name: 'sidebar.right.pane.tab', key: MAP_TAB_ID }, () => h(MapSidebar, { ctx }))
        })
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
