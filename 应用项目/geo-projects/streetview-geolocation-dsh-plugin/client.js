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
    const { useEffect, useState, useCallback, useRef, useMemo } = React
    const module = { exports: {} }
    const exports = module.exports

    const PANEL_ID = 'dsh-tuxun-knowledge'
    const ENDPOINT = '/plugins/dsh-tuxun-knowledge/config'
    const MAP_PANEL_ID = 'dsh-tuxun-map'
    const MAP_ENDPOINT = '/plugins/dsh-tuxun-knowledge/map'
    const MAP_KIND = 'tuxun-map'
    const MAP_TAB_ID = 'dsh-tuxun-knowledge.map'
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
        toolCallLimit: String(policy?.toolCallLimit ?? 40),
        dailyTimeMinutes: String(policy?.dailyTimeMinutes ?? 180),
        timeWarnPercent: String(policy?.timeWarnPercent ?? 80),
        enforceTimeBudget: policy?.enforceTimeBudget !== false,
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
        enforceTimeBudget: Boolean(draft.enforceTimeBudget),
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
            h('div', { className: 'txp-stat-label' }, '每图每服务比例'),
            h('div', { className: 'txp-stat-value' }, Number(status.fraction) * 100 + '%'),
            h('div', { className: 'txp-stat-note' }, '时区 ' + (status.timezone || '—') + ' · 今日审计 ' + (status.auditsToday ?? 0) + ' 条'),
          ),
          tb ? h('div', { className: 'txp-stat' },
            h('div', { className: 'txp-stat-label' }, '今日时间预算'),
            h('div', { className: 'txp-stat-value', style: { fontSize: '17px' } }, minutesText(tb.dailyUsedSeconds) + ' / ' + tb.dailyMinutes + ' 分钟'),
            h('div', { className: 'txp-stat-note' },
              '本图 ' + (tb.active ? minutesText(tb.perImageUsedSeconds) + ' / ' + tb.perImageMinutes + ' 分钟' : '未计时') +
              (tb.active ? ' · 工具 ' + (tb.toolCallsUsed ?? 0) + ' / ' + (tb.toolCallLimit ?? '—') + ' 次' : '') +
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

    const MODE_PRESETS = [
      { id: 'quick', name: '快速', desc: '5 分钟 · 15 次工具调用', values: { perImageTimeMinutes: 5, toolCallLimit: 15, dailyTimeMinutes: 120 } },
      { id: 'standard', name: '标准', desc: '15 分钟 · 40 次工具调用', values: { perImageTimeMinutes: 15, toolCallLimit: 40, dailyTimeMinutes: 180 } },
      { id: 'deep', name: '深挖', desc: '30 分钟 · 90 次工具调用', values: { perImageTimeMinutes: 30, toolCallLimit: 90, dailyTimeMinutes: 360 } },
      { id: 'marathon', name: '长考', desc: '60 分钟 · 180 次工具调用', values: { perImageTimeMinutes: 60, toolCallLimit: 180, dailyTimeMinutes: 720 } },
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
          enforceTimeBudget: true,
        }))
        setError('')
        setNotice('已套用「' + preset.name + '」模式；点击下方「保存并立即生效」后生效。')
      }

      if (showAdvanced) {
        return h(ConfigPage, { onBack: () => setShowAdvanced(false), backLabel: '← 返回图寻参数' })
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
              h('h1', { className: 'txp-title' }, '图寻参数'),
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
                    '模式同时设置每题时长、工具调用上限、每日时间预算和到点停止；不改每日图片数、服务额度或 Key。',
                  ),
                ),
                h(
                  'section',
                  { className: 'txp-card' },
                  h('div', { className: 'txp-card-head' },
                    h('h2', { className: 'txp-card-title' }, '每题限制'),
                    h('span', { className: 'txp-muted' }, '硬上限 · 到点/到限后模型必须收束作答'),
                  ),
                  h(
                    'div',
                    { className: 'txp-grid' },
                    h(NumField, {
                      label: '每题时长上限（分钟）', value: draft.perImageTimeMinutes, min: 1, max: 240, step: 1,
                      onChange: setField('perImageTimeMinutes'), hint: '开案到封案的墙钟时间；到点后停止新的工具调用，提醒模型用现有证据作答。',
                    }),
                    h(NumField, {
                      label: '每题工具调用上限（次）', value: draft.toolCallLimit, min: 1, max: 500, step: 1,
                      onChange: setField('toolCallLimit'), hint: '联网搜索、读图、知识库、地理数据等都计次；账本与配额查看不计次。',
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
              h('h1', { className: 'txp-title' }, '图寻参数 · 高级设置'),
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

    // ── 图寻地点图：无第三方地图库的轻量 Web Mercator 瓦片地图 ─────────────
    // 不 require maplibre（DSH 客户端不能随意 require 未声明依赖）。
    // 坐标统一 WGS-84；底图 Esri World Street Map / World Imagery 免 Key，仅用于候选核对。
    const TILE_SOURCES = {
      street: {
        label: '街道', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      },
      satellite: {
        label: '卫星', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      },
    }
    const MAP_COLORS = { supported: '#22c55e', uncertain: '#f59e0b', rejected: '#94a3b8', '候选': '#38bdf8', open: '#38bdf8' }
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

    function fetchMapSnapshot() {
      return fetch(requestUrl(MAP_ENDPOINT), { credentials: 'same-origin', cache: 'no-store' }).then(async response => {
        const body = await response.json().catch(() => ({}))
        if (!response.ok || body.ok === false) throw new Error(body.error || ('HTTP ' + response.status))
        return body
      })
    }
    function useMapSnapshot(intervalMs) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const refresh = useCallback(async () => {
        try {
          const body = await fetchMapSnapshot()
          setSnapshot(body)
          setError('')
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally { setLoading(false) }
      }, [])
      useEffect(() => {
        refresh()
        const timer = setInterval(refresh, intervalMs)
        return () => clearInterval(timer)
      }, [refresh, intervalMs])
      return { snapshot, error, loading, refresh }
    }

    function GeoMap({ snapshot }) {
      const points = useMemo(() => (snapshot?.current?.hypotheses ?? []).filter(h =>
        typeof h.lat === 'number' && typeof h.lon === 'number' && Number.isFinite(h.lat) && Number.isFinite(h.lon),
      ), [snapshot])
      const signature = (snapshot?.current?.id ?? '') + '|' + points.map(p => [p.id, p.lat, p.lon].join(':')).join('|')
      const [view, setView] = useState(() => fitMapView(points))
      const [source, setSource] = useState('street')
      const [selected, setSelected] = useState(null)
      const [size, setSize] = useState({ w: 640, h: 420 })
      const hostRef = useRef(null)
      const drag = useRef(null)
      const fitted = useRef('')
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
        if (fitted.current === signature || !points.length) return
        fitted.current = signature
        setView(fitMapView(points))
        setSelected(null)
      }, [signature, points])
      useEffect(() => { if (selected && !points.some(p => p.id === selected)) setSelected(null) }, [points, selected])

      const z = clamp(Math.round(view.zoom), 1, 18)
      const center = mapProject(view.lon, view.lat, z)
      const left = center.x - size.w / 2
      const top = center.y - size.h / 2
      const tiles = []
      const template = TILE_SOURCES[source].url
      const limit = 2 ** z
      for (let tx = Math.floor(left / 256); tx <= Math.floor((left + size.w) / 256); tx++) {
        for (let ty = Math.floor(top / 256); ty <= Math.floor((top + size.h) / 256); ty++) {
          if (ty < 0 || ty >= limit) continue
          const wrapped = ((tx % limit) + limit) % limit
          tiles.push({ key: z + '/' + tx + '/' + ty, url: tileUrl(template, z, wrapped, ty), x: tx * 256 - left, y: ty * 256 - top })
        }
      }
      const move = (dx, dy) => {
        const world = 256 * (2 ** z)
        setView(prev => {
          let lon = prev.lon + dx / world * 360
          if (lon > 180) lon -= 360
          if (lon < -180) lon += 360
          const lat = clamp(prev.lat + dy / world * 360 * Math.cos(prev.lat * Math.PI / 180), -82, 82)
          return { ...prev, lon, lat, zoom: z }
        })
      }
      const zoomBy = delta => setView(prev => ({ ...prev, zoom: clamp(Math.round(prev.zoom) + delta, 1, 18) }))
      const active = points.find(p => p.id === selected)
      const btn = {
        width: 32, height: 32, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))',
        background: 'var(--dsw-alias-bg-layer-2, #202532)', color: 'var(--dsw-alias-label-primary, #e5e7eb)',
        cursor: 'pointer', fontSize: 16, lineHeight: '30px', textAlign: 'center', padding: 0,
      }
      return h('div', {
        ref: hostRef,
        style: {
          position: 'relative', overflow: 'hidden', width: '100%', flex: '1 1 auto', minHeight: 340,
          background: '#10141c', cursor: drag.current ? 'grabbing' : 'grab', touchAction: 'none', userSelect: 'none',
        },
        onPointerDown: event => {
          if (event.button !== 0 || event.target?.closest?.('button')) return
          try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
          drag.current = { x: event.clientX, y: event.clientY }
        },
        onPointerMove: event => {
          if (!drag.current) return
          move(drag.current.x - event.clientX, drag.current.y - event.clientY)
          drag.current = { x: event.clientX, y: event.clientY }
        },
        onPointerUp: () => { drag.current = null },
        onPointerCancel: () => { drag.current = null },
        onWheel: event => { event.preventDefault(); zoomBy(event.deltaY > 0 ? -1 : 1) },
      },
        ...tiles.map(t => h('img', {
          key: t.key, src: t.url, alt: '', draggable: false,
          style: { position: 'absolute', left: t.x, top: t.y, width: 256, height: 256, pointerEvents: 'none' },
        })),
        ...points.map((p, index) => {
          const pos = mapProject(p.lon, p.lat, z)
          const sx = pos.x - left, sy = pos.y - top
          if (sx < -30 || sy < -30 || sx > size.w + 30 || sy > size.h + 30) return null
          const color = MAP_COLORS[p.status] || MAP_COLORS['候选']
          const isSelected = p.id === selected
          return h('button', {
            key: p.id, type: 'button', title: p.label,
            onPointerDown: event => event.stopPropagation(),
            onClick: event => { event.stopPropagation(); setSelected(p.id) },
            style: {
              position: 'absolute', left: sx, top: sy, transform: 'translate(-50%, -100%)',
              height: 26, minWidth: 26, maxWidth: 160, padding: '0 7px', borderRadius: 13,
              border: '2px solid ' + (isSelected ? '#fff' : 'rgba(255,255,255,.82)'),
              background: color, color: '#081018', fontWeight: 700, fontSize: 12, cursor: 'pointer',
              boxShadow: '0 2px 7px rgba(0,0,0,.45)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            },
          }, index + 1 + ' ' + p.label)
        }),
        h('div', { style: { position: 'absolute', right: 8, top: 8, display: 'flex', flexDirection: 'column', gap: 6 } },
          h('button', { type: 'button', style: btn, title: '放大', onClick: () => zoomBy(1) }, '+'),
          h('button', { type: 'button', style: btn, title: '缩小', onClick: () => zoomBy(-1) }, '−'),
          h('button', {
            type: 'button', style: { ...btn, width: 'auto', padding: '0 8px', fontSize: 12 }, title: '重新适配全部候选',
            onClick: () => { fitted.current = ''; if (points.length) { fitted.current = signature; setView(fitMapView(points)) } },
          }, '适配'),
        ),
        h('div', { style: { position: 'absolute', left: 8, top: 8, display: 'flex', gap: 4 } },
          ...Object.entries(TILE_SOURCES).map(([key, item]) => h('button', {
            key, type: 'button', onClick: () => setSource(key),
            style: { ...btn, width: 'auto', padding: '0 9px', fontSize: 12, opacity: source === key ? 1 : 0.72,
              background: source === key ? 'var(--dsw-alias-bg-layer-4, #343b4b)' : 'var(--dsw-alias-bg-layer-2, #202532)' },
          }, item.label)),
        ),
        active && h('div', {
          style: {
            position: 'absolute', left: 10, right: 10, bottom: 24, padding: '8px 10px', borderRadius: 10,
            background: 'rgba(16,20,28,.9)', color: '#e5e7eb', border: '1px solid rgba(255,255,255,.14)',
            fontSize: 12, lineHeight: 1.55, pointerEvents: 'auto',
          },
        },
          h('div', { style: { fontWeight: 700, marginBottom: 2 } },
            active.label + ' · ' + active.status + (active.confidence === null ? '' : ' · 把握 ' + active.confidence + '%'),
          ),
          h('div', null, (active.level || '未分层') + ' · 支持 ' + active.supports + ' / 反对 ' + active.rejects
            + ' · ' + Number(active.lat).toFixed(5) + ', ' + Number(active.lon).toFixed(5)),
          active.note ? h('div', { style: { color: '#cbd5e1' } }, active.note) : null,
        ),
        !points.length && h('div', {
          style: {
            position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', padding: '12px 16px',
            borderRadius: 12, background: 'rgba(16,20,28,.9)', color: '#e5e7eb', fontSize: 13, textAlign: 'center', maxWidth: '85%',
          },
        }, '当前案件没有带坐标的候选。模型在 geocode/路网/实测后调用 tuxun_ledger add_hypothesis 或 update_hypothesis，并传 lat、lon，标记就会自动出现在这里。'),
        h('div', {
          style: { position: 'absolute', left: 8, bottom: 5, fontSize: 10, color: '#dbe3ef', background: 'rgba(16,20,28,.62)', padding: '1px 5px', borderRadius: 5 },
        }, '底图 © Esri · 候选坐标为 WGS-84 · 拖拽平移 / 滚轮缩放'),
      )
    }

    function MapHeader({ snapshot, state, onRefresh, onBack, onDock }) {
      const current = state.snapshot?.current
      const total = current?.hypotheses?.length ?? 0
      const located = (current?.hypotheses ?? []).filter(h => typeof h.lat === 'number' && typeof h.lon === 'number').length
      const b = { ...buttonStyle, padding: '5px 10px', fontSize: 12 }
      return h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '12px 14px 9px' } },
        h('div', { style: { flex: '1 1 220px', minWidth: 0 } },
          h('div', { style: { fontSize: 16, fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, '图寻地点图'),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            current ? (current.title + ' · ' + located + '/' + total + ' 个候选有坐标' + (current.status === 'closed' ? ' · 已封案' : '')) : '暂无案件',
          ),
        ),
        onDock ? h('button', { type: 'button', style: b, onClick: onDock }, '停靠到右侧栏') : null,
        h('button', { type: 'button', style: b, onClick: onRefresh }, '刷新'),
        onBack ? h('button', { type: 'button', style: b, onClick: onBack }, '返回') : null,
      )
    }

    function MapLegend({ snapshot }) {
      const hyps = snapshot?.current?.hypotheses ?? []
      if (!hyps.length) return null
      return h('div', {
        style: {
          padding: '8px 12px', display: 'flex', flexWrap: 'wrap', gap: '5px 10px', fontSize: 12,
          color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-1)',
        },
      }, ...hyps.map((p, i) => {
        const has = typeof p.lat === 'number' && typeof p.lon === 'number'
        return h('span', { key: p.id, style: { opacity: has ? 1 : 0.5 } },
          (i + 1) + '. ' + p.label + (has ? '' : '（未定位）') + ' · ' + p.status,
        )
      }))
    }

    function MapPage({ onBack, onDock }) {
      const state = useMapSnapshot(3000)
      return h('div', { className: 'txp-map-page', style: { height: '100%', width: '100%', display: 'flex', flexDirection: 'column', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden' } },
        h(MapHeader, { snapshot: state.snapshot, state, onRefresh: state.refresh, onBack, onDock }),
        state.error ? h('div', { style: { padding: '6px 14px', color: 'var(--dsw-alias-label-danger, #ef4444)', fontSize: 12 } }, '读取地图数据失败：' + state.error) : null,
        h(GeoMap, { snapshot: state.snapshot }),
        h(MapLegend, { snapshot: state.snapshot }),
      )
    }

    function MapSidebar() {
      const state = useMapSnapshot(3000)
      return h('div', { style: { height: '100%', width: '100%', display: 'flex', flexDirection: 'column', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden' } },
        h(MapHeader, { snapshot: state.snapshot, state, onRefresh: state.refresh }),
        state.error ? h('div', { style: { padding: '6px 12px', color: 'var(--dsw-alias-label-danger, #ef4444)', fontSize: 12 } }, '读取失败：' + state.error) : null,
        state.snapshot?.current?.summary ? h('div', { style: { padding: '0 12px 8px', fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, '结论：' + state.snapshot.current.summary) : null,
        h(GeoMap, { snapshot: state.snapshot }),
        h(MapLegend, { snapshot: state.snapshot }),
      )
    }

    function MapIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', style: { flex: 'none' } },
        h('path', { d: 'M12 21s7-5.3 7-11a7 7 0 1 0-14 0c0 5.7 7 11 7 11Z' }),
        h('circle', { cx: 12, cy: 10, r: 2.5 }),
      )
    }

    function apply(ctx) {
      const slots = ctx.get ? ctx.get('slots') : undefined
      if (!slots) return
      const back = () => {
        try { ctx.get('layout')?.selectPanel(null) } catch {}
      }
      const dock = () => {
        try {
          const right = ctx.get ? ctx.get('sidebarRight') : undefined
          if (right?.openTab) right.openTab(MAP_KIND)
        } catch {}
      }
      slots.inject('sidebar.panellist', () =>
        slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: '图寻参数' }, PanelIcon),
      )
      slots.inject('sidebar.panellist', () =>
        slots.register({ name: 'sidebar.panellist', id: MAP_PANEL_ID, order: 13, label: '图寻地图' }, MapIcon),
      )
      slots.inject('main', () =>
        slots.register({ name: 'main', key: PANEL_ID }, () => h(SimpleConfigPage, { onBack: back })),
      )
      slots.inject('main', () =>
        slots.register({ name: 'main', key: MAP_PANEL_ID }, () => h(MapPage, { onBack: back, onDock: dock })),
      )
      // 右侧栏第一个 Tab：在右栏默认引导页中提供「图寻地点图」入口，可停靠并自动刷新。
      const tabs = ctx.get ? ctx.get('sidebarRightTabs') : undefined
      if (tabs?.register) {
        const registerTab = () => tabs.register({
          id: MAP_TAB_ID,
          kind: MAP_KIND,
          title: () => '图寻地点图',
          guide: {
            order: 20,
            title: () => '图寻地点图',
            description: () => '把证据账本里的候选地点按坐标打在地图上，随定位更新',
          },
        })
        if (typeof ctx.effect === 'function') ctx.effect(registerTab, 'tuxun-map.tab')
        else registerTab()
        slots.inject('sidebar.right.pane.tab', () =>
          slots.register({ name: 'sidebar.right.pane.tab', key: MAP_TAB_ID }, MapSidebar),
        )
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
