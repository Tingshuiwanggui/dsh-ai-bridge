/* dsh-ai-bridge settings — browser half.
 * Adds an "AI 交互桥" section to the DSH Web settings page. The section reads
 * the plugin's current model + the models the running profile already has,
 * through the same-origin /api/ai-bridge/settings route served by the host.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ai-bridge',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    const labelStyle = { display: 'block', margin: '6px 0 4px', fontSize: 13, opacity: 0.8 }
    const selectStyle = {
      padding: '4px 8px',
      minWidth: 280,
      border: '1px solid #8884',
      borderRadius: 4,
      background: 'transparent',
      color: 'inherit',
      fontSize: 13,
    }

    function AiBridgeSection() {
      const [state, setState] = useState({ loading: true, provider: '', model: '', models: [] })
      const [error, setError] = useState('')

      useEffect(() => {
        let alive = true
        fetch('/api/dsh-ai-bridge/settings')
          .then((r) => r.json())
          .then((d) => {
            if (!alive) return
            if (!d || d.ok === false) throw new Error((d && d.error) || 'load failed')
            setState({ loading: false, ...d.data })
          })
          .catch((e) => alive && setState((s) => ({ ...s, loading: false, error: String(e.message || e) })))
        return () => {
          alive = false
        }
      }, [])

      const save = (event) => {
        const value = event.target.value
        const cut = value.indexOf('|')
        const provider = cut >= 0 ? value.slice(0, cut) : ''
        const model = cut >= 0 ? value.slice(cut + 1) : value
        fetch('/api/dsh-ai-bridge/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider, model }),
        })
          .then((r) => r.json())
          .then((d) => {
            if (!d || d.ok === false) throw new Error((d && d.error) || 'save failed')
            setState((s) => ({ ...s, provider: d.data.provider, model: d.data.model }))
            setError('')
          })
          .catch((e) => setError(String(e.message || e)))
      }

      if (state.loading) return h('div', { style: { padding: '8px 0', fontSize: 13, opacity: 0.7 } }, '载入中…')
      const n = state.models.length
      return h(
        'div',
        { style: { padding: '8px 0', fontSize: 13 } },
        h('div', { style: { marginBottom: 8, opacity: 0.75 } }, '插件任务默认使用哪个模型；选择会保存到 ~/.dsh/ai-bridge/config.json'),
        h('div', { style: { marginBottom: 8, opacity: 0.6, fontSize: 12 } },
          state.uptime ? '桥已运行 ' + state.uptime + ' 秒' : '桥未连接'),
        h('label', { style: labelStyle }, 'AI 交互桥 · 默认模型'),
        h(
          'select',
          { value: state.provider ? state.provider + '|' + state.model : '', onChange: save, style: selectStyle },
          n === 0 && h('option', { value: '' }, '（未检测到已激活模型）'),
          state.models.map((m, i) => h('option', { key: i, value: m.provider + '|' + m.model, style: { color: '#222', background: '#fff' } }, m.label || m.provider + ' · ' + m.model)),
        ),
        error ? h('div', { style: { color: '#d33', marginTop: 8 } }, error) : null,
      )
    }

    // 照酒馆写法：直接 ctx.effect + slots.inject，不提前检查 slots（apply 时
    // slots 可能尚未就绪，检查了就会 return，等于没注册）。
    function apply(ctx) {
      const slots = ctx.slots
      return ctx.effect(() =>
        slots.inject('settings.section', () =>
          slots.register(
            { name: 'settings.section', id: 'dsh-ai-bridge', order: 50, label: () => 'AI 交互桥' },
            AiBridgeSection,
          ),
        ), 'dsh-ai-bridge: settings section')
    }

    module.exports.inject = ['slots']

    module.exports.apply = apply
    return module.exports
  },
})