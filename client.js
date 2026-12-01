/**
 * The Gemini subscription settings surface.
 *
 * Registers one Settings section with two tabs — 开始 and 模型 — plus the
 * navigation icon. Every value shown comes from the host over the plugin's own
 * authenticated RPC channel; no secret is ever sent to the browser.
 *
 * Written in the plain module format DSH serves for client plugins, so there is
 * no build step: React comes from the page's module table.
 */

window.__ModuleLoader__.load({
  id: 'dsh-gemini-guard',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'settings.geminiGuard'
    const PACKAGE = 'dsh-gemini-guard'
    const PROVIDER = 'gemini-guard'

    /**
     * Card-friendly providers that DSH can already route without this plugin:
     * they speak the OpenAI-compatible protocol the dormant pi-ai adapter serves.
     * Model ids move, so each row names a family rather than fixed ids.
     */
    const ALT_PROVIDERS = Object.freeze([
      {
        name: 'OpenRouter',
        base: 'https://openrouter.ai/api/v1',
        billing: 'https://openrouter.ai/settings/credits',
        match: ['openrouter'],
        noteKey: 'altOpenrouter',
      },
      {
        name: 'Groq',
        base: 'https://api.groq.com/openai/v1',
        billing: 'https://console.groq.com/settings/billing',
        match: ['groq'],
        noteKey: 'altGroq',
      },
      {
        name: 'xAI Grok',
        base: 'https://api.x.ai/v1',
        billing: 'https://console.x.ai/home',
        match: ['xai', 'x.ai', 'grok'],
        noteKey: 'altXai',
      },
      {
        name: 'Mistral',
        base: 'https://api.mistral.ai/v1',
        billing: 'https://console.mistral.ai/billing/',
        match: ['mistral'],
        noteKey: 'altMistral',
      },
    ])

    /* ------------------------------------------------------------------ copy */

    const dictionaries = {
      zh: {
        nav: 'Gemini 订阅',
        title: 'Gemini 订阅',
        blurb: '在 DSH 中使用 Gemini 订阅：额度撞线时那一步不会丢——等到窗口重开自动续跑，或自动改用 API Key 接力。',
        tabStart: '开始',
        tabModels: '模型',
        refresh: '刷新',
        loading: '读取中…',
        retry: '重试',
        saveFailed: '保存失败：',
        requestFailed: '请求失败：',
        loginTitle: '登录',
        signedIn: '已登录',
        signedOut: '未登录',
        email: '账号',
        tier: '订阅档位',
        project: '项目',
        ineligible: '该账号不符合订阅条件',
        loginBrowser: '浏览器登录',
        loginDevice: '设备代码登录',
        cancel: '取消',
        waitingBrowser: '已打开浏览器，请在其中完成 Google 授权…',
        openAuthPage: '没弹出窗口？点这里打开授权页面',
        waitingDevice: '请在任意设备打开下面的地址，输入设备代码：',
        devicePage: '打开验证页面',
        logout: '退出登录',
        quotaTitle: '订阅额度',
        quotaRefresh: '刷新',
        quotaEmpty: '登录后可读取 Gemini 返回的额度窗口。',
        quotaApikey: 'API Key 模式没有账号额度窗口；额度由 Google 按 Key 计费与限速。',
        quotaRemaining: '剩余',
        quotaResetAt: '重置于',
        quotaModel: '模型',
        quotaNoData: '这个账号暂时没有返回额度窗口。',
        quotaWarn: '额度低于提醒阈值，注意节奏。',
        displayTitle: '额度显示与提醒',
        displayMode: '额度显示',
        displayPercent: '百分比',
        displayBar: '进度条',
        displayDetailed: '详细',
        warnTitle: '额度提醒',
        warnOff: '关闭',
        warn20: '剩余 20%',
        warn50: '剩余 50%',
        displayHint: '只改变本页额度卡的呈现方式；数据始终来自 Gemini 的额度接口。',
        resumeTitle: '额度撞线续跑',
        resumeOff: '关闭',
        resume5: '等 5 分钟',
        resume10: '等 10 分钟',
        resume30: '等 30 分钟',
        resumeHint: '额度用尽、且重置时刻在所选时间之内时，DSH 会等窗口重开并自动重跑同一步，不需要你重新发消息；超出上限就立即失败并说明原因，不会空转。若同时存了 API Key，会先让它接力。',
        runway: '按最近消耗，预计还能约',
        runwayUnit: '次对话',
        runwayAvg: '平均每次消耗',
        relayNotice: '上一次请求撞线后已自动改用 API Key 续跑',
        egressTitle: '出口与风控',
        egressGuardOn: '开启',
        egressGuardOff: '关闭',
        egressGuard: '防风控守卫',
        egressStable: '地址稳定',
        egressDrifting: '刚漂移',
        egressOffline: '探测失败',
        egressUnknown: '未探测',
        egressMeasured: '上次测量',
        egressJustNow: '刚刚',
        egressMinutesAgo: '分钟前',
        egressGuardOffHint: '守卫已关闭：登录、刷新与请求节奏都不再受限，上面的地址只用于显示。',
        egressDisplayOnly: '仅显示',
        egressIp: '出口',
        egressRegion: '地区',
        egressStableFor: '已稳定',
        egressWait: '还需约',
        egressMinutes: '分钟',
        egressProbe: '重新探测',
        egressProbing: '探测中…',
        egressHint: '风控最容易被触发的组合是「换节点后立刻登录或刷新令牌」。开启后：刚漂移时登录会被推迟到地址稳定；令牌刷新改到提前进行，漂移期间推迟到过期前；请求降到单并发并加最小间隔。它只降低被风控的概率，不能保证一定不被验证。',
        egressPinned: '固定出口',
        egressPinPlaceholder: '固定一个出口 IP（可留空，仅用于告警）',
        egressPinSave: '固定',
        egressPinClear: '取消固定',
        egressPinMismatch: '当前出口与固定地址不一致',
        egressNoProxy: '没有检测到 HTTP(S)_PROXY：直连时的出口就是这个网络的公网地址。',
        egressProbeFailed: '探测失败：',
        riskTitle: '账号风控',
        riskTripped: '已暂停请求',
        riskRemaining: '还剩约',
        riskNone: '最近没有触发风控事件。',
        riskReset: '我已处理，解除冷却',
        riskKind_verify: '要求验证',
        riskKind_banned: '权限封禁',
        riskKind_forbidden: '请求被拒',
        riskKind_auth: '凭据失效',
        riskKind_ratelimit: '限流',
        riskVerifyTitle: '需要你本人完成 Google 验证',
        riskVerifyStep1: '在做验证时用的那个网络上打开验证页（别一边挂节点一边验：验证通过的地址才是可信地址）。',
        riskVerifyStep2: '优先点「试试其他方式」：备用邮箱、已登录设备确认、恢复代码，通常比短信更稳。',
        riskVerifyStep3: '短信提示「此号码验证次数过多」是个号段限制，换一个能收短信的号码即可，不必与账号绑定。',
        riskVerifyStep4: '验证通过前别发任何请求；通过后在页面「解除冷却」，并把当前出口固定下来。',
        riskOpenVerify: '打开官方验证页',
        altTitle: 'Gemini 不可用时的替代（仅指路）',
        altHint: '这些走 OpenAI 兼容接口，DSH 自带的模型路由已经支持：设置 → 模型 → 添加提供方，选 OpenAI 兼容 / 自定义网关，填下面的 Base URL 和你的 Key 即可。本页只做指路，不查询余额、不聚合目录、不代办支付——余额与套餐请看专门的模型面板类插件。',
        altCopy: '复制 Base URL',
        altCopied: '已复制',
        altNote: '需要代理才能访问的，先把代理配好再填；Key 只在宿主侧使用。',
        altBilling: '充值 / 控制台',
        altBound: '已接入',
        altUnbound: '未接入',
        altOthers: '这个 profile 里还注册了这些路由：',
        altNone: '除了本插件，这个 profile 里还没有其他模型路由。',
        altOpenrouter: '一个 Key 通吃多家：Llama / Qwen / DeepSeek / Grok / Gemini 都有',
        altGroq: '速度极快、单价低：Llama、Qwen、Kimi 等开源模型',
        altXai: 'Grok 系列，定位对标 Gemini Pro',
        altMistral: '欧洲合规路线，Mistral Large / Medium',
        apiTitle: 'API Key 兜底',
        apiHint: '没有订阅额度、或想用 AI Studio 的免费额度时，可以填一个 Gemini API Key。保存后会改用 Key 直接调用，不再走账号额度。',
        apiPlaceholder: '粘贴以 AIza 开头的 Key',
        apiSave: '保存并验证',
        apiVerify: '验证中…',
        apiClear: '移除 Key',
        apiSaved: '已保存：',
        apiActive: '当前使用 API Key',
        apiIdle: '当前未使用 API Key',
        modeSubscription: '订阅',
        modeApiKey: 'API Key',
        modeNone: '未接入',
        modelsTitle: '模型',
        modelsHint: '这些模型会出现在会话输入栏的模型菜单里。默认模型用于「模型」页的探针与建议。',
        modelsRefresh: '刷新目录',
        catalogAccount: '这份目录来自你的账号（登录后自动读取）',
        catalogApikey: '这份目录来自 API Key 的 /models 列表',
        catalogBuiltin: '还没有模型目录：登录账号或填入 API Key 后，这里会自动拉取该账号真正可用的模型。',
        catalogUpdated: '更新于',
        catalogEmpty: '登录后会自动出现模型目录；当前账号没有返回任何模型。',
        defaultBadge: '默认',
        setDefault: '设为默认',
        probe: '测试',
        probing: '测试中…',
        probeOk: '连通正常，模型回复：',
        probeFail: '测试失败：',
        contextWindow: '上下文',
        outputCap: '最大输出',
        reasoningYes: '可调思考等级',
        reasoningNo: '不支持思考等级',
        reasoningBaked: '强度已写在模型名',
        statusSaved: '已保存',
        needLogin: '先登录或填入 API Key，模型才能真正调用。',
        footnote: '登录凭据只保存在本机 DSH 状态目录，不会发往前端页面。',
      },
      en: {
        nav: 'Gemini subscription',
        title: 'Gemini subscription',
        blurb: 'Use Gemini in DSH: sign in with a Google account to read server-reported quota, fall back to an API key, no Gemini CLI required.',
        tabStart: 'Start',
        tabModels: 'Models',
        refresh: 'Refresh',
        loading: 'Loading…',
        retry: 'Retry',
        saveFailed: 'Could not save: ',
        requestFailed: 'Request failed: ',
        loginTitle: 'Sign in',
        signedIn: 'Signed in',
        signedOut: 'Not signed in',
        email: 'Account',
        tier: 'Plan',
        project: 'Project',
        ineligible: 'This account is not eligible for the subscription',
        loginBrowser: 'Browser sign-in',
        loginDevice: 'Device code',
        cancel: 'Cancel',
        waitingBrowser: 'Finish the Google consent in the browser window…',
        openAuthPage: 'No window? Open the consent page',
        waitingDevice: 'Open the address below on any device and enter this code:',
        devicePage: 'Open verification page',
        logout: 'Sign out',
        quotaTitle: 'Subscription quota',
        quotaRefresh: 'Refresh',
        quotaEmpty: 'Sign in to read the quota window Gemini reports.',
        quotaApikey: 'An API key has no account quota window; Google bills and rate-limits the key itself.',
        quotaRemaining: 'remaining',
        quotaResetAt: 'resets',
        quotaModel: 'Model',
        quotaNoData: 'This account reported no quota window yet.',
        quotaWarn: 'Quota is below the reminder threshold.',
        displayTitle: 'Quota display and reminder',
        displayMode: 'Show quota as',
        displayPercent: 'Percent',
        displayBar: 'Bar',
        displayDetailed: 'Detailed',
        warnTitle: 'Remind me',
        warnOff: 'Off',
        warn20: 'Below 20%',
        warn50: 'Below 50%',
        displayHint: 'Changes only how this page draws the quota card; the numbers always come from Gemini.',
        resumeTitle: 'Quota-line continuation',
        resumeOff: 'Off',
        resume5: 'Wait 5 min',
        resume10: 'Wait 10 min',
        resume30: 'Wait 30 min',
        resumeHint: 'When quota runs out and the window reopens within the chosen time, DSH waits and re-runs the same step — you do not resend the message. Beyond the ceiling it fails immediately with the reason instead of spinning. A stored API key is tried first.',
        runway: 'About',
        runwayUnit: 'more requests',
        runwayAvg: 'Average per request',
        relayNotice: 'The last request crossed the quota line and continued on the API key',
        egressTitle: 'Egress and risk control',
        egressGuardOn: 'On',
        egressGuardOff: 'Off',
        egressGuard: 'Risk-control guard',
        egressStable: 'Address stable',
        egressDrifting: 'Just moved',
        egressOffline: 'Probe failed',
        egressUnknown: 'Not measured',
        egressMeasured: 'measured',
        egressJustNow: 'just now',
        egressMinutesAgo: 'min ago',
        egressGuardOffHint: 'Guard off: sign-in, refresh and request pacing are unrestricted; the address above is display-only.',
        egressDisplayOnly: 'Display only',
        egressIp: 'Exit',
        egressRegion: 'Region',
        egressStableFor: 'stable for',
        egressWait: 'about',
        egressMinutes: 'min to go',
        egressProbe: 'Measure again',
        egressProbing: 'Measuring…',
        egressHint: 'The combination that trips risk control is "new node, then sign in or refresh a token". While enabled: sign-in waits for the address to settle; refreshes happen ahead of expiry and are deferred to the edge while drifting; requests drop to one at a time with a minimum gap. This lowers the chance of a challenge — it cannot guarantee one will never appear.',
        egressPinned: 'Pinned exit',
        egressPinPlaceholder: 'Pin an exit IP (optional, warning only)',
        egressPinSave: 'Pin',
        egressPinClear: 'Unpin',
        egressPinMismatch: 'The current exit differs from the pinned address',
        egressNoProxy: 'No HTTP(S)_PROXY detected: the exit is this network\'s public address.',
        egressProbeFailed: 'Probe failed: ',
        riskTitle: 'Account risk control',
        riskTripped: 'Requests paused',
        riskRemaining: 'about',
        riskNone: 'No risk-control event recently.',
        riskReset: 'Handled — clear the cooldown',
        riskKind_verify: 'Verification required',
        riskKind_banned: 'Entitlement disabled',
        riskKind_forbidden: 'Request refused',
        riskKind_auth: 'Credential rejected',
        riskKind_ratelimit: 'Rate limited',
        riskVerifyTitle: 'Google wants you to verify this account',
        riskVerifyStep1: 'Open the verification page on the network you will keep using — verifying through a rotating node teaches Google that the rotating address is the trusted one.',
        riskVerifyStep2: 'Try "Try another way" first: backup email, a signed-in device, or recovery codes are usually steadier than SMS.',
        riskVerifyStep3: 'If SMS says this number has been used too often, that is a per-number limit — any number that receives SMS works, it need not belong to the account.',
        riskVerifyStep4: 'Send no requests until verification passes; afterwards press clear-cooldown and pin the current exit address.',
        riskOpenVerify: 'Open the official verification page',
        altTitle: 'Alternatives when Gemini is unavailable (pointer only)',
        altHint: 'These speak the OpenAI-compatible protocol that DSH already routes: Settings → Models → add a provider, choose OpenAI-compatible / custom gateway, then paste the Base URL below and your key. This page only points; it does not query balances, aggregate catalogs, or handle payment — use a dedicated model-panel plugin for that.',
        altCopy: 'Copy Base URL',
        altCopied: 'Copied',
        altNote: 'Providers that need a proxy: set the proxy first. The key is only ever used on the host side.',
        altBilling: 'Top up / console',
        altBound: 'Connected',
        altUnbound: 'Not connected',
        altOthers: 'Other routes registered in this profile:',
        altNone: 'No other model routes are registered in this profile yet.',
        altOpenrouter: 'One key, many vendors: Llama / Qwen / DeepSeek / Grok / Gemini',
        altGroq: 'Very fast and cheap: open models such as Llama, Qwen, Kimi',
        altXai: 'Grok models, positioned against Gemini Pro',
        altMistral: 'EU-compliance route: Mistral Large / Medium',
        apiTitle: 'API key fallback',
        apiHint: 'Use a Gemini API key when the account has no subscription entitlement, or to spend AI Studio quota instead.',
        apiPlaceholder: 'Paste a key starting with AIza',
        apiSave: 'Save and verify',
        apiVerify: 'Verifying…',
        apiClear: 'Remove key',
        apiSaved: 'Saved: ',
        apiActive: 'Using an API key',
        apiIdle: 'No API key in use',
        modeSubscription: 'Subscription',
        modeApiKey: 'API key',
        modeNone: 'Not connected',
        modelsTitle: 'Models',
        modelsHint: 'These models appear in the composer model menu. The default model is what this page tests.',
        modelsRefresh: 'Refresh catalog',
        catalogAccount: 'This catalog comes from your account (read after sign-in)',
        catalogApikey: 'This catalog comes from the API key\'s /models listing',
        catalogBuiltin: 'No catalog yet: sign in or add an API key and the models that account actually holds are read automatically.',
        catalogUpdated: 'updated',
        catalogEmpty: 'The catalog appears after sign-in; this account returned no models.',
        defaultBadge: 'Default',
        setDefault: 'Set default',
        probe: 'Test',
        probing: 'Testing…',
        probeOk: 'Reachable. Model replied: ',
        probeFail: 'Test failed: ',
        contextWindow: 'Context',
        outputCap: 'Max output',
        reasoningYes: 'Adjustable thinking',
        reasoningNo: 'Fixed thinking',
        reasoningBaked: 'Intensity is in the name',
        statusSaved: 'Saved',
        needLogin: 'Sign in or add an API key before models can actually be called.',
        footnote: 'Credentials stay in the local DSH state directory and never reach this page.',
      },
    }

    /* ------------------------------------------------------------------- rpc */

    function createRpc(transport) {
      return async function call(endpoint, payload, signal) {
        const reply = await transport.call('/api', `gemini-guard/${endpoint}`, payload, signal)
        if (reply?.ok !== true) throw new Error(reply?.error?.message ?? 'Gemini RPC failed')
        return reply.value
      }
    }

    /* ------------------------------------------------------------------ atoms */

    function Button(props) {
      const { variant = 'secondary', busy = false, children, ...rest } = props
      return h('button', {
        type: 'button',
        className: `gx-btn gx-btn-${variant}`,
        ...rest,
        disabled: rest.disabled === true || busy,
      }, busy ? h('span', { className: 'gx-spinner', 'aria-hidden': true }) : null, children)
    }

    function Segmented(props) {
      const { options, value, onChange, label } = props
      return h('div', { className: 'gx-segmented', role: 'group', 'aria-label': label },
        options.map(option => h('button', {
          key: option.value,
          type: 'button',
          className: 'gx-segment',
          'aria-pressed': option.value === value,
          onClick: () => { if (option.value !== value) onChange(option.value) },
        }, option.label)))
    }

    function Card(props) {
      return h('section', { className: 'gx-card' }, [
        h('div', { className: 'gx-card-head', key: 'head' }, [
          h('h2', { className: 'gx-card-title', key: 'title' }, props.title),
          props.actions === undefined ? null : h('div', { className: 'gx-card-actions', key: 'actions' }, props.actions),
        ]),
        props.children,
      ])
    }

    function FieldRow(props) {
      return h('div', { className: 'gx-row' }, [
        h('span', { className: 'gx-row-label', key: 'label' }, props.label),
        h('span', { className: 'gx-row-value', key: 'value' }, props.children),
      ])
    }

    const percent = fraction => `${Math.max(0, Math.min(1, fraction)) * 100 >= 10
      ? Math.round(Math.max(0, Math.min(1, fraction)) * 100)
      : (Math.max(0, Math.min(1, fraction)) * 100).toFixed(1)}%`

    function timeText(value) {
      if (typeof value !== 'string' || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return value
      return date.toLocaleString()
    }

    /* -------------------------------------------------------------- quota card */

    function QuotaCard(props) {
      const { t, status, busy, onRefresh } = props
      const quota = status?.quota ?? { available: false, reason: '', buckets: [] }
      const display = status?.preferences?.quotaDisplay ?? 'percent'
      const warnAt = status?.preferences?.quotaWarnAt ?? 0
      const signedIn = status?.account?.signedIn === true
      const overall = quota.buckets.length === 0
        ? null
        : quota.buckets.reduce((min, bucket) => Math.min(min, bucket.remainingFraction), 1)
      const warn = overall !== null && warnAt > 0 && overall * 100 <= warnAt
      let body
      if (!quota.available) {
        body = h('div', { className: 'gx-empty' }, quota.reason !== '' ? quota.reason : t('quotaEmpty'))
      } else if (quota.buckets.length === 0) {
        body = h('div', { className: 'gx-empty' }, t('quotaNoData'))
      } else if (display === 'detailed') {
        body = h('div', { className: 'gx-quota-list' }, quota.buckets.map(bucket => h('div', { className: 'gx-quota-row', key: bucket.modelId }, [
          h('div', { className: 'gx-quota-row-head', key: 'head' }, [
            h('code', { className: 'gx-mono', key: 'id' }, bucket.modelId),
            h('span', { className: `gx-quota-pct${bucket.remainingFraction * 100 <= 20 ? ' is-low' : ''}`, key: 'pct' }, percent(bucket.remainingFraction)),
          ]),
          h('div', { className: 'gx-bar', key: 'bar' }, h('div', {
            className: `gx-bar-fill${bucket.remainingFraction * 100 <= 20 ? ' is-low' : ''}`,
            style: { width: percent(bucket.remainingFraction) },
          })),
          bucket.resetTime === '' ? null : h('div', { className: 'gx-quota-reset', key: 'reset' }, `${t('quotaResetAt')} ${timeText(bucket.resetTime)}`),
        ])))
      } else if (display === 'bar') {
        body = h('div', { className: 'gx-quota-single' }, [
          h('div', { className: 'gx-bar gx-bar-lg', key: 'bar' }, h('div', {
            className: `gx-bar-fill${warn ? ' is-low' : ''}`,
            style: { width: percent(overall ?? 0) },
          })),
          h('div', { className: 'gx-quota-caption', key: 'caption' },
            `${percent(overall ?? 0)} ${t('quotaRemaining')}`
            + (quota.buckets[0]?.resetTime ? ` · ${t('quotaResetAt')} ${timeText(quota.buckets[0].resetTime)}` : '')),
        ])
      } else {
        body = h('div', { className: 'gx-quota-single' }, [
          h('div', { className: 'gx-quota-big', key: 'big' }, percent(overall ?? 0)),
          h('div', { className: 'gx-quota-caption', key: 'caption' },
            `${t('quotaRemaining')} · ${quota.buckets.length} ${t('quotaModel')}`
            + (quota.buckets[0]?.resetTime ? ` · ${t('quotaResetAt')} ${timeText(quota.buckets[0].resetTime)}` : '')),
        ])
      }
      return h(Card, {
        title: t('quotaTitle'),
        actions: h(Button, { onClick: onRefresh, busy, disabled: !signedIn }, t('quotaRefresh')),
      }, [
        warn ? h('div', { className: 'gx-warn', key: 'warn', role: 'status' }, t('quotaWarn')) : null,
        h('div', { key: 'body' }, body),
        status?.runway?.requests === null || status?.runway?.requests === undefined
          ? null
          : h('div', { className: 'gx-runway', key: 'runway' },
              `${t('runway')} ${status.runway.requests} ${t('runwayUnit')}`
              + (status.runway.average === null ? '' : ` · ${t('runwayAvg')} ${(status.runway.average * 100).toFixed(1)}%`)),
      ])
    }

    /* ------------------------------------------------------- continuation card */

    function EgressCard(props) {
      const { t, status, busy, actions, pinDraft } = props
      const egress = status?.egress ?? {
        phase: 'unknown', ip: '', loc: '', remainingMs: 0, stableForMs: 0, drifts: 0,
        measuredAgoMs: 0, failures: 0, lastError: '',
      }
      const guard = status?.preferences?.egressGuard ?? 'on'
      const pinned = status?.preferences?.pinnedIp ?? ''
      // With the guard off the reading is informational only, so it must not be
      // labelled "stable" (which implies enforcement) and has no phase colour.
      const phaseLabel = guard === 'off' ? t('egressDisplayOnly')
        : egress.phase === 'stable' ? t('egressStable')
          : egress.phase === 'drifting' ? t('egressDrifting')
            : egress.phase === 'offline' ? t('egressOffline') : t('egressUnknown')
      const phaseClass = guard === 'off' ? ''
        : egress.phase === 'stable' ? ' is-ok'
          : egress.phase === 'drifting' ? ' is-warn'
            : egress.phase === 'offline' ? ' is-error' : ''
      const dotClass = guard === 'off' ? ''
        : egress.phase === 'stable' ? ' is-on'
          : (egress.phase === 'drifting' || egress.phase === 'offline') ? ' is-key' : ''
      // "measured N min ago" is shown so a stale reading can never masquerade as
      // a live one; a failed probe says so in its own phase.
      const measuredText = !Number.isFinite(egress.measuredAgoMs) ? ''
        : egress.measuredAgoMs < 60_000 ? `${t('egressMeasured')} ${t('egressJustNow')}`
          : `${t('egressMeasured')} ${Math.round(egress.measuredAgoMs / 60_000)} ${t('egressMinutesAgo')}`
      return h(Card, {
        title: t('egressTitle'),
        actions: h(Button, { onClick: () => actions.probeEgress(), busy: busy === 'egress' },
          busy === 'egress' ? t('egressProbing') : t('egressProbe')),
      }, [
        h('div', { className: 'gx-egress', key: 'head' }, [
          h('span', { className: `gx-dot${dotClass}`, key: 'dot' }),
          h('code', { className: 'gx-mono', key: 'ip' }, egress.ip === '' ? '—' : egress.ip),
          egress.loc === '' ? null : h('span', { className: 'gx-chip', key: 'loc' }, egress.loc),
          h('span', { className: `gx-egress-phase${phaseClass}`, key: 'phase' }, phaseLabel),
          egress.phase === 'drifting'
            ? h('span', { className: 'gx-hint', key: 'wait' }, `${t('egressWait')} ${Math.max(1, Math.ceil(egress.remainingMs / 60000))} ${t('egressMinutes')}`)
            : null,
          egress.phase === 'stable'
            ? h('span', { className: 'gx-hint', key: 'for' }, `${t('egressStableFor')} ${Math.max(1, Math.round(egress.stableForMs / 60000))} ${t('egressMinutes')}`)
            : null,
          measuredText === '' ? null : h('span', { className: 'gx-hint', key: 'measured' }, measuredText),
        ]),
        h('div', { className: 'gx-field', key: 'guard' }, [
          h('span', { className: 'gx-field-label', key: 'label' }, t('egressGuard')),
          h(Segmented, {
            key: 'seg',
            label: t('egressGuard'),
            value: guard,
            options: [
              { value: 'on', label: t('egressGuardOn') },
              { value: 'off', label: t('egressGuardOff') },
            ],
            onChange: value => actions.setPreference('egressGuard', value),
          }),
        ]),
        guard === 'off'
          ? h('p', { className: 'gx-warn', key: 'offhint', role: 'status' }, t('egressGuardOffHint'))
          : h('p', { className: 'gx-hint', key: 'hint' }, t('egressHint')),
        egress.phase === 'offline' && egress.lastError !== ''
          ? h('p', { className: 'gx-warn', key: 'lastError', role: 'status' }, `${t('egressProbeFailed')}${egress.lastError}`)
          : null,
        status?.proxy === false ? h('p', { className: 'gx-hint', key: 'noproxy' }, t('egressNoProxy')) : null,
        h('div', { className: 'gx-inline', key: 'pin' }, [
          h('input', {
            key: 'input',
            className: 'gx-input',
            type: 'text',
            autoComplete: 'off',
            spellCheck: false,
            placeholder: t('egressPinPlaceholder'),
            value: pinDraft,
            onChange: event => actions.setPinDraft(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') actions.pinEgress() },
          }),
          h(Button, { key: 'save', onClick: () => actions.pinEgress() }, t('egressPinSave')),
          pinned === '' ? null : h(Button, { key: 'clear', onClick: () => actions.clearPin() }, t('egressPinClear')),
        ]),
        pinned !== '' ? h('p', { className: 'gx-hint', key: 'pinned' }, `${t('egressPinned')} · ${pinned}`) : null,
        egress.pinnedMismatch === true ? h('p', { className: 'gx-warn', key: 'mismatch', role: 'status' }, t('egressPinMismatch')) : null,
      ])
    }

    function RiskCard(props) {
      const { t, status, busy, actions } = props
      const risk = status?.risk ?? { tripped: false, remainingMs: 0, reason: '', recent: [] }
      const kindLabel = kind => {
        const key = `riskKind_${kind}`
        const text = t(key)
        return text === key ? kind : text
      }
      const verifyEvent = (risk.recent ?? []).slice().reverse().find(event => event.kind === 'verify')
      const steps = [1, 2, 3, 4].map(index => t(`riskVerifyStep${index}`))
      return h(Card, {
        title: t('riskTitle'),
        actions: risk.tripped
          ? h(Button, { onClick: () => actions.resetRisk(), busy: busy === 'risk' }, t('riskReset'))
          : null,
      }, [
        risk.tripped
          ? h('p', { className: 'gx-error', key: 'tripped', role: 'alert' },
              `${t('riskTripped')} · ${t('riskRemaining')} ${Math.max(1, Math.ceil(risk.remainingMs / 60000))} ${t('egressMinutes')}`
              + (risk.reason === '' ? '' : ` · ${risk.reason}`))
          : h('p', { className: 'gx-hint', key: 'none' }, t('riskNone')),
        risk.recent === undefined || risk.recent.length === 0
          ? null
          : h('div', { className: 'gx-risk-list', key: 'list' }, risk.recent.slice().reverse().map((event, index) => h('div', {
              className: 'gx-risk-row',
              key: `${event.at}-${index}`,
            }, [
              h('span', { className: 'gx-chip', key: 'kind' }, kindLabel(event.kind)),
              h('code', { className: 'gx-mono', key: 'status' }, String(event.status)),
              h('span', { className: 'gx-hint', key: 'time' }, timeText(new Date(event.at).toISOString())),
            ]))),
        verifyEvent === undefined
          ? null
          : h('div', { className: 'gx-verify', key: 'verify' }, [
              h('p', { className: 'gx-verify-title', key: 'title' }, t('riskVerifyTitle')),
              h('ol', { className: 'gx-verify-steps', key: 'steps' }, steps.map((text, index) => h('li', { key: index }, text))),
              verifyEvent.url === ''
                ? null
                : h('a', {
                    className: 'gx-link',
                    key: 'open',
                    href: verifyEvent.url,
                    target: '_blank',
                    rel: 'noreferrer noopener',
                  }, t('riskOpenVerify')),
            ]),
      ])
    }

    function ResumeCard(props) {
      const { t, status, actions } = props
      const cap = status?.preferences?.resumeCapMs ?? 10 * 60 * 1000
      return h(Card, { title: t('resumeTitle') }, [
        h('div', { className: 'gx-field', key: 'field' }, [
          h('span', { className: 'gx-field-label', key: 'label' }, t('resumeTitle')),
          h(Segmented, {
            key: 'seg',
            label: t('resumeTitle'),
            value: cap,
            options: [
              { value: 0, label: t('resumeOff') },
              { value: 5 * 60 * 1000, label: t('resume5') },
              { value: 10 * 60 * 1000, label: t('resume10') },
              { value: 30 * 60 * 1000, label: t('resume30') },
            ],
            onChange: value => actions.setPreference('resumeCapMs', value),
          }),
        ]),
        h('p', { className: 'gx-hint', key: 'hint' }, t('resumeHint')),
      ])
    }

    /* ------------------------------------------------------------ start panel */

    function StartPanel(props) {
      const { t, status, login, busy, error, actions, pinDraft } = props
      const account = status?.account
      const signedIn = account?.signedIn === true
      const apiKeySet = account?.apiKeySet === true
      const pending = login !== null && ['waiting-browser', 'waiting-device', 'exchanging'].includes(login.phase)
      const loginBody = []
      if (pending && login.phase === 'waiting-browser') {
        loginBody.push(h('p', { className: 'gx-hint', key: 'wait' }, t('waitingBrowser')))
        if (typeof login.authUrl === 'string' && login.authUrl !== '') {
          loginBody.push(h('p', { className: 'gx-hint', key: 'open' }, h('a', {
            href: login.authUrl,
            target: '_blank',
            rel: 'noreferrer noopener',
            className: 'gx-link',
          }, t('openAuthPage'))))
        }
        loginBody.push(h('div', { className: 'gx-inline', key: 'cancel' },
          h(Button, { onClick: () => actions.cancelLogin() }, t('cancel'))))
      } else if (pending && login.phase === 'waiting-device') {
        loginBody.push(h('p', { className: 'gx-hint', key: 'wait' }, t('waitingDevice')))
        loginBody.push(h('div', { className: 'gx-device-code', key: 'code' }, h('code', null, login.userCode)))
        loginBody.push(h('p', { className: 'gx-hint', key: 'page' }, h('a', {
          href: login.verificationUri,
          target: '_blank',
          rel: 'noreferrer noopener',
          className: 'gx-link',
        }, `${t('devicePage')} · ${login.verificationUri}`)))
        loginBody.push(h('div', { className: 'gx-inline', key: 'cancel' },
          h(Button, { onClick: () => actions.cancelLogin() }, t('cancel'))))
      }
      return h('div', { className: 'gx-panel' }, [
        h(Card, { key: 'login', title: t('loginTitle') }, [
          h('div', { className: 'gx-account', key: 'account' }, [
            h('div', { className: 'gx-account-main', key: 'main' }, [
              h('div', { className: 'gx-account-status', key: 'status' }, [
                h('span', { className: `gx-dot${signedIn ? ' is-on' : ''}${apiKeySet && !signedIn ? ' is-key' : ''}`, key: 'dot' }),
                h('span', { key: 'text' }, signedIn ? t('signedIn') : (apiKeySet ? t('modeApiKey') : t('signedOut'))),
                h('span', { className: 'gx-chip', key: 'mode' },
                  signedIn ? t('modeSubscription') : (apiKeySet ? t('modeApiKey') : t('modeNone'))),
              ]),
              signedIn && account.email !== '' ? h(FieldRow, { key: 'email', label: t('email') }, account.email) : null,
              signedIn && account.tierName !== '' ? h(FieldRow, { key: 'tier', label: t('tier') },
                `${account.tierName}${account.tierId === '' ? '' : ` (${account.tierId})`}`) : null,
              signedIn && account.projectId !== '' ? h(FieldRow, { key: 'project', label: t('project') },
                h('code', { className: 'gx-mono' }, account.projectId)) : null,
              signedIn && account.ineligible !== '' ? h('p', { className: 'gx-warn', key: 'ineligible' }, `${t('ineligible')}：${account.ineligible}`) : null,
            ]),
            h('div', { className: 'gx-account-actions', key: 'actions' }, signedIn
              ? h(Button, { onClick: () => actions.logout() }, t('logout'))
              : [
                  h(Button, { key: 'browser', variant: 'primary', busy: busy === 'browser', onClick: () => actions.signIn('browser') }, t('loginBrowser')),
                  h(Button, { key: 'device', busy: busy === 'device', onClick: () => actions.signIn('device') }, t('loginDevice')),
                ]),
          ]),
          ...loginBody,
        ]),
        h(QuotaCard, {
          key: 'quota',
          t,
          status,
          busy: busy === 'quota',
          onRefresh: () => actions.refreshQuota(),
        }),
        h(ResumeCard, { key: 'resume', t, status, actions }),
        h(EgressCard, { key: 'egress', t, status, busy, actions, pinDraft }),
        h(RiskCard, { key: 'risk', t, status, busy, actions }),
        h(Card, { key: 'display', title: t('displayTitle') }, [
          h('div', { className: 'gx-field', key: 'mode' }, [
            h('span', { className: 'gx-field-label', key: 'label' }, t('displayMode')),
            h(Segmented, {
              key: 'seg',
              label: t('displayMode'),
              value: status?.preferences?.quotaDisplay ?? 'percent',
              options: [
                { value: 'percent', label: t('displayPercent') },
                { value: 'bar', label: t('displayBar') },
                { value: 'detailed', label: t('displayDetailed') },
              ],
              onChange: value => actions.setPreference('quotaDisplay', value),
            }),
          ]),
          h('div', { className: 'gx-field', key: 'warn' }, [
            h('span', { className: 'gx-field-label', key: 'label' }, t('warnTitle')),
            h(Segmented, {
              key: 'seg',
              label: t('warnTitle'),
              value: status?.preferences?.quotaWarnAt ?? 0,
              options: [
                { value: 0, label: t('warnOff') },
                { value: 20, label: t('warn20') },
                { value: 50, label: t('warn50') },
              ],
              onChange: value => actions.setPreference('quotaWarnAt', value),
            }),
          ]),
          h('p', { className: 'gx-hint', key: 'hint' }, t('displayHint')),
        ]),
        h(Card, { key: 'api', title: t('apiTitle') }, [
          h('p', { className: 'gx-hint', key: 'hint' }, t('apiHint')),
          h('div', { className: 'gx-inline', key: 'row' }, [
            h('input', {
              key: 'input',
              className: 'gx-input',
              type: 'password',
              autoComplete: 'off',
              spellCheck: false,
              placeholder: t('apiPlaceholder'),
              value: props.apiKeyDraft,
              onChange: event => actions.setApiKeyDraft(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') actions.saveApiKey() },
            }),
            h(Button, {
              key: 'save',
              variant: 'primary',
              busy: busy === 'api',
              disabled: props.apiKeyDraft.trim() === '',
              onClick: () => actions.saveApiKey(),
            }, busy === 'api' ? t('apiVerify') : t('apiSave')),
            apiKeySet ? h(Button, { key: 'clear', onClick: () => actions.clearApiKey() }, t('apiClear')) : null,
          ]),
          h('p', { className: 'gx-hint', key: 'state' }, apiKeySet
            ? `${t('apiActive')} · ${t('apiSaved')}${account.apiKeyHint}`
            : t('apiIdle')),
        ]),
        status?.relay?.at > 0
          ? h('p', { key: 'relay', className: 'gx-runway', role: 'status' },
              `${t('relayNotice')} · ${timeText(new Date(status.relay.at).toISOString())}`
              + (status.relay.model === '' ? '' : ` · ${status.relay.model}`))
          : null,
        error === '' ? null : h('div', { key: 'error', className: 'gx-error', role: 'alert' }, error),
        h('p', { key: 'foot', className: 'gx-foot' }, t('footnote')),
      ])
    }

    /* ----------------------------------------------------------- models panel */

    function catalogText(t, catalog) {
      const at = catalog?.at ?? 0
      const when = at > 0 ? ` · ${t('catalogUpdated')} ${timeText(new Date(at).toISOString())}` : ''
      if (catalog?.source === 'account') return `${t('catalogAccount')}${when}`
      if (catalog?.source === 'apikey') return `${t('catalogApikey')}${when}`
      return t('catalogBuiltin')
    }

    function AltProviders(props) {
      const { t, providers } = props
      const [copied, setCopied] = React.useState('')
      const copy = async (base) => {
        try {
          await navigator.clipboard.writeText(base)
          setCopied(base)
          setTimeout(() => setCopied(''), 1500)
        } catch {
          /* clipboard can be denied; the URL is still on screen to select */
        }
      }
      const known = Array.isArray(providers) ? providers : []
      // A preset counts as connected when a registered route names that vendor.
      const boundTo = (preset) => known.find(route => preset.match.some(key =>
        String(route.id).toLowerCase().includes(key) || String(route.name).toLowerCase().includes(key)))
      const unmatched = known.filter(route => !ALT_PROVIDERS.some(preset => preset.match.some(key =>
        String(route.id).toLowerCase().includes(key) || String(route.name).toLowerCase().includes(key))))
      return h(Card, { title: t('altTitle') }, [
        h('p', { className: 'gx-hint', key: 'hint' }, t('altHint')),
        h('div', { className: 'gx-alt-list', key: 'list' }, ALT_PROVIDERS.map((provider) => {
          const bound = boundTo(provider)
          return h('div', { className: 'gx-alt-row', key: provider.name }, [
            h('span', { className: 'gx-alt-name', key: 'name' }, provider.name),
            h('code', { className: 'gx-mono gx-alt-base', key: 'base' }, provider.base),
            h('span', { className: 'gx-hint gx-alt-note', key: 'note' }, t(provider.noteKey)),
            h('span', { className: `gx-chip${bound === undefined ? '' : ' is-accent'}`, key: 'state' },
              bound === undefined ? t('altUnbound') : t('altBound')),
            h(Button, { key: 'copy', onClick: () => copy(provider.base) }, copied === provider.base ? t('altCopied') : t('altCopy')),
            h('a', {
              key: 'billing',
              className: 'gx-link gx-alt-link',
              href: provider.billing,
              target: '_blank',
              rel: 'noreferrer noopener',
            }, t('altBilling')),
          ])
        })),
        h('p', { className: 'gx-hint', key: 'others' }, unmatched.length === 0
          ? t('altNone')
          : `${t('altOthers')}${unmatched.map(route => route.name || route.id).join('、')}`),
        h('p', { className: 'gx-hint', key: 'note2' }, t('altNote')),
      ])
    }

    function ModelsPanel(props) {
      const { t, status, models, catalog, providers, busy, probe, error, actions } = props
      const defaultModel = status?.defaultModel ?? ''
      return h('div', { className: 'gx-panel' }, [
        h(Card, {
          key: 'models',
          title: t('modelsTitle'),
          actions: h(Button, { onClick: () => actions.refreshModels(), busy: busy === 'models' }, t('modelsRefresh')),
        }, [
          h('p', { className: 'gx-hint', key: 'hint' }, t('modelsHint')),
          h('p', { className: 'gx-hint', key: 'source' }, catalogText(t, catalog)),
          models.length === 0 ? h('div', { className: 'gx-empty', key: 'empty' }, t('catalogEmpty')) : null,
          h('div', { className: 'gx-models', key: 'list' }, models.map(model => h('div', {
            className: `gx-model${model.id === defaultModel ? ' is-default' : ''}`,
            key: model.id,
          }, [
            h('div', { className: 'gx-model-main', key: 'main' }, [
              h('div', { className: 'gx-model-title', key: 'title' }, [
                h('span', { className: 'gx-model-name', key: 'name' }, model.name),
                h('code', { className: 'gx-mono', key: 'id' }, model.id),
                model.id === defaultModel ? h('span', { className: 'gx-chip is-accent', key: 'default' }, t('defaultBadge')) : null,
              ]),
              model.description === '' ? null : h('div', { className: 'gx-model-desc', key: 'desc' }, model.description),
              h('div', { className: 'gx-model-meta', key: 'meta' }, [
                h('span', { key: 'ctx' }, `${t('contextWindow')} ${Math.round(model.contextWindow / 1024)}K`),
                h('span', { key: 'out' }, `${t('outputCap')} ${Math.round(model.maxOutputTokens / 1024)}K`),
                h('span', { key: 'reason' }, model.baked
                  ? t('reasoningBaked')
                  : (model.reasoning ? t('reasoningYes') : t('reasoningNo'))),
              ]),
              probe !== null && probe.id === model.id && probe.text !== '' ? h('div', {
                className: `gx-probe${probe.failed ? ' is-error' : ''}`,
                key: 'probe',
                role: 'status',
              }, probe.failed ? `${t('probeFail')}${probe.text}` : `${t('probeOk')}${probe.text}`) : null,
            ]),
            h('div', { className: 'gx-model-actions', key: 'actions' }, [
              model.id === defaultModel ? null : h(Button, {
                key: 'default',
                onClick: () => actions.setDefaultModel(model.id),
              }, t('setDefault')),
              h(Button, {
                key: 'probe',
                busy: busy === `probe:${model.id}`,
                onClick: () => actions.probe(model.id),
              }, busy === `probe:${model.id}` ? t('probing') : t('probe')),
            ]),
          ]))),
        ]),
        status?.account?.signedIn === true || status?.account?.apiKeySet === true
          ? null
          : h('div', { key: 'need', className: 'gx-warn', role: 'status' }, t('needLogin')),
        h(AltProviders, { key: 'alt', t, providers }),
        error === '' ? null : h('div', { key: 'error', className: 'gx-error', role: 'alert' }, error),
      ])
    }

    /* -------------------------------------------------------------- the root */

    function IconMark(props) {
      const size = props.size ?? 44
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 64 64',
        'aria-hidden': true,
        className: 'gx-mark',
      }, [
        h('rect', { key: 'bg', x: 2, y: 2, width: 60, height: 60, rx: 15, fill: 'var(--gx-mark-bg, #1f5fd0)' }),
        h('path', {
          key: 'spark',
          d: 'M32 12c1.6 8.6 5.8 12.8 14.4 14.4C37.8 28 33.6 32.2 32 40.8 30.4 32.2 26.2 28 17.6 26.4 26.2 24.8 30.4 20.6 32 12Z',
          fill: '#ffffff',
        }),
        h('path', {
          key: 'small',
          d: 'M46 40c.8 4 2.7 5.9 6.7 6.7-4 .8-5.9 2.7-6.7 6.7-.8-4-2.7-5.9-6.7-6.7 4-.8 5.9-2.7 6.7-6.7Z',
          fill: '#bcd8ff',
        }),
      ])
    }

    function SubscriptionSection(props) {
      const { t, rpc } = props
      const [tab, setTab] = React.useState('start')
      const [status, setStatus] = React.useState(null)
      const [models, setModels] = React.useState([])
      const [catalog, setCatalog] = React.useState({ source: 'none', at: 0 })
      const [providers, setProviders] = React.useState([])
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [login, setLogin] = React.useState(null)
      const [probe, setProbe] = React.useState(null)
      const [apiKeyDraft, setApiKeyDraft] = React.useState('')
      const [pinDraft, setPinDraft] = React.useState('')
      const loginId = login?.id

      const fail = (prefix, problem) => setError(`${prefix}${problem instanceof Error ? problem.message : String(problem)}`)

      const loadStatus = React.useCallback(async (signal) => {
        try {
          const next = await rpc('status', {}, signal)
          setStatus(next)
        } catch (problem) {
          if (signal?.aborted !== true) fail(`${t('requestFailed')}`, problem)
        }
      }, [rpc, t])

      const loadModels = React.useCallback(async (signal) => {
        try {
          const next = await rpc('models', {}, signal)
          setModels(Array.isArray(next?.models) ? next.models : [])
          setCatalog({ source: next?.source ?? 'none', at: Number.isFinite(next?.at) ? next.at : 0 })
          // Which other model routes this profile has wired. Read-only, so a
          // failing read leaves the list empty rather than blocking the page.
          try {
            const listed = await rpc('providers', {}, signal)
            setProviders(Array.isArray(listed?.providers) ? listed.providers : [])
          } catch {
            setProviders([])
          }
        } catch (problem) {
          if (signal?.aborted !== true) fail(`${t('requestFailed')}`, problem)
        }
      }, [rpc, t])

      React.useEffect(() => {
        const controller = new AbortController()
        void loadStatus(controller.signal)
        void loadModels(controller.signal)
        return () => controller.abort()
      }, [loadStatus, loadModels])

      // Poll exactly one in-flight sign-in attempt, and stop as soon as it settles.
      React.useEffect(() => {
        if (loginId === undefined || loginId === null) return undefined
        const controller = new AbortController()
        const timer = setInterval(async () => {
          try {
            const next = await rpc('login/status', { id: loginId }, controller.signal)
            const view = next?.login
            if (view === undefined) return
            setLogin(view)
            if (view.phase === 'ready') {
              setLogin(null)
              await loadStatus(controller.signal)
              await loadModels(controller.signal)
            } else if (['error', 'expired', 'cancelled', 'unknown'].includes(view.phase)) {
              setLogin(null)
              if (view.phase !== 'cancelled' && view.message !== '') setError(view.message)
            }
          } catch (problem) {
            if (controller.signal.aborted !== true) fail(`${t('requestFailed')}`, problem)
          }
        }, 1500)
        return () => {
          controller.abort()
          clearInterval(timer)
        }
      }, [loginId, rpc, loadStatus, loadModels, t])

      const actions = {
        async signIn(method) {
          setBusy(method)
          setError('')
          try {
            const next = await rpc('login/start', { method })
            const view = next?.login
            setLogin(view ?? null)
            if (method === 'browser' && typeof view?.authUrl === 'string' && view.authUrl !== '') {
              window.open(view.authUrl, '_blank', 'noopener,noreferrer')
            }
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async cancelLogin() {
          if (login?.id === undefined) return
          try {
            await rpc('login/cancel', { id: login.id })
          } catch {
            /* the attempt may already be gone */
          }
          setLogin(null)
        },
        async logout() {
          setBusy('logout')
          setError('')
          try {
            await rpc('logout', {})
            await loadStatus()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async saveApiKey() {
          const key = apiKeyDraft.trim()
          if (key === '') return
          setBusy('api')
          setError('')
          try {
            await rpc('api-key/set', { key })
            setApiKeyDraft('')
            await loadStatus()
            await loadModels()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async clearApiKey() {
          setBusy('api')
          setError('')
          try {
            await rpc('api-key/clear', {})
            await loadStatus()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async refreshQuota() {
          setBusy('quota')
          setError('')
          try {
            await rpc('quota/refresh', {})
            await loadStatus()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async setPreference(field, value) {
          setStatus(current => (current === null ? current : {
            ...current,
            preferences: { ...current.preferences, [field]: value },
          }))
          try {
            await rpc('preferences/update', { [field]: value })
          } catch (problem) {
            fail(`${t('saveFailed')}`, problem)
            await loadStatus()
          }
        },
        async setDefaultModel(id) {
          try {
            await rpc('default-model/select', { id })
            await loadStatus()
          } catch (problem) {
            fail(`${t('saveFailed')}`, problem)
          }
        },
        async refreshModels() {
          setBusy('models')
          setError('')
          try {
            await rpc('models/refresh', {})
            await loadModels()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async probe(id) {
          setBusy(`probe:${id}`)
          setProbe(null)
          try {
            const next = await rpc('models/probe', { id })
            setProbe({ id, text: String(next?.text ?? ''), failed: false })
          } catch (problem) {
            setProbe({ id, text: problem instanceof Error ? problem.message : String(problem), failed: true })
          } finally {
            setBusy('')
          }
        },
        setApiKeyDraft: value => setApiKeyDraft(value),
        setPinDraft: value => setPinDraft(value),
        async probeEgress() {
          setBusy('egress')
          setError('')
          try {
            await rpc('egress/probe', {})
            await loadStatus()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
        async pinEgress() {
          setError('')
          try {
            await rpc('egress/pin', { ip: pinDraft.trim() })
            await loadStatus()
          } catch (problem) {
            fail(`${t('saveFailed')}`, problem)
          }
        },
        async clearPin() {
          setPinDraft('')
          setError('')
          try {
            await rpc('egress/clear-pin', {})
            await loadStatus()
          } catch (problem) {
            fail(`${t('saveFailed')}`, problem)
          }
        },
        async resetRisk() {
          setBusy('risk')
          setError('')
          try {
            await rpc('risk/reset', {})
            await loadStatus()
          } catch (problem) {
            fail(`${t('requestFailed')}`, problem)
          } finally {
            setBusy('')
          }
        },
      }

      return h('div', { className: 'gx-root' }, [
        h('header', { className: 'gx-head', key: 'head' }, [
          h(IconMark, { key: 'mark', size: 44 }),
          h('div', { className: 'gx-head-main', key: 'main' }, [
            h('div', { className: 'gx-title-row', key: 'title' }, [
              h('h1', { className: 'gx-title', key: 'name' }, t('title')),
              h('span', { className: 'gx-version', key: 'version' }, `v${status?.version ?? '…'}`),
            ]),
            h('p', { className: 'gx-blurb', key: 'blurb' }, t('blurb')),
          ]),
          h('div', { className: 'gx-head-actions', key: 'actions' }, h(Button, {
            onClick: () => { void loadStatus(); void loadModels() },
            busy: busy === 'reload',
          }, t('refresh'))),
        ]),
        h('div', { className: 'gx-tabs', role: 'tablist', key: 'tabs' }, [
          h('button', {
            key: 'start',
            type: 'button',
            role: 'tab',
            'aria-selected': tab === 'start',
            className: `gx-tab${tab === 'start' ? ' is-active' : ''}`,
            onClick: () => setTab('start'),
          }, t('tabStart')),
          h('button', {
            key: 'models',
            type: 'button',
            role: 'tab',
            'aria-selected': tab === 'models',
            className: `gx-tab${tab === 'models' ? ' is-active' : ''}`,
            onClick: () => setTab('models'),
          }, t('tabModels')),
        ]),
        tab === 'start'
          ? h(StartPanel, {
              key: 'start-panel',
              t,
              status,
              login,
              busy,
              error,
              actions,
              apiKeyDraft,
              pinDraft,
            })
          : h(ModelsPanel, { key: 'models-panel', t, status, models, catalog, providers, busy, probe, error, actions }),
      ])
    }

    /* ----------------------------------------------------------------- styles */

    const STYLE = `
.gx-root{--gx-mark-bg:#1f5fd0;display:flex;flex-direction:column;gap:12px;max-width:820px;padding-bottom:24px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.gx-head{display:flex;align-items:flex-start;gap:12px}
.gx-mark{flex:none;border-radius:12px}
.gx-head-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.gx-title-row{display:flex;align-items:center;gap:8px}
.gx-title{margin:0;font-size:16px;font-weight:600;line-height:24px}
.gx-version{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.gx-blurb{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.gx-head-actions{flex:none;display:flex;gap:8px}
.gx-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l2);margin-bottom:2px}
.gx-tab{appearance:none;border:0;background:transparent;padding:6px 10px;margin-bottom:-1px;border-bottom:2px solid transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer}
.gx-tab:hover{color:var(--dsw-alias-label-primary)}
.gx-tab.is-active{border-bottom-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-label-primary);font-weight:600}
.gx-tab:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:2px;border-radius:4px}
.gx-panel{display:flex;flex-direction:column;gap:12px}
.gx-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-layer-1)}
.gx-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.gx-card-title{margin:0;font-size:13px;font-weight:600;line-height:20px}
.gx-card-actions{display:flex;gap:8px}
.gx-account{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.gx-account-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.gx-account-actions{flex:none;display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.gx-account-status{display:flex;align-items:center;gap:8px;font-weight:600}
.gx-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-dimmed)}
.gx-dot.is-on{background:var(--dsw-alias-state-success-primary,#18a058)}
.gx-dot.is-key{background:var(--dsw-alias-state-warn-label,#d48806)}
.gx-chip{flex:none;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:500;line-height:18px}
.gx-chip.is-accent{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.gx-row{display:flex;gap:8px;font-size:12px;line-height:18px}
.gx-row-label{flex:none;min-width:52px;color:var(--dsw-alias-label-tertiary)}
.gx-row-value{min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
.gx-mono{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px}
.gx-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}
.gx-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.gx-btn:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:2px}
.gx-btn:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
.gx-btn-primary{border-color:transparent;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-1)}
.gx-btn-primary:hover:not(:disabled){background:var(--dsw-alias-label-secondary)}
.gx-spinner{width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:gx-spin .7s linear infinite}
@keyframes gx-spin{to{transform:rotate(360deg)}}
.gx-field{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.gx-field-label{flex:none;min-width:76px;color:var(--dsw-alias-label-secondary);font-size:12px}
.gx-segmented{display:inline-flex;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);gap:2px}
.gx-segment{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;padding:3px 10px;border-radius:6px;cursor:pointer}
.gx-segment[aria-pressed=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.gx-segment:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}
.gx-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.gx-link{color:var(--dsw-alias-label-link,var(--dsw-alias-label-primary));text-decoration:underline;text-underline-offset:2px}
.gx-inline{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.gx-input{flex:1;min-width:200px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.gx-input:focus{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px;border-color:transparent}
.gx-empty{padding:18px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center}
.gx-bar{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.gx-bar-lg{height:8px}
.gx-bar-fill{height:100%;border-radius:999px;background:var(--dsw-alias-label-primary);transition:width .2s ease}
.gx-bar-fill.is-low{background:var(--dsw-alias-state-error-primary,#d03050)}
.gx-quota-single{display:flex;flex-direction:column;gap:8px}
.gx-quota-big{font-size:24px;font-weight:600;line-height:32px}
.gx-quota-caption{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.gx-quota-list{display:flex;flex-direction:column;gap:10px}
.gx-quota-row{display:flex;flex-direction:column;gap:4px}
.gx-quota-row-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.gx-quota-pct{color:var(--dsw-alias-label-secondary);font-size:12px}
.gx-quota-pct.is-low{color:var(--dsw-alias-state-error-primary,#d03050)}
.gx-quota-reset{color:var(--dsw-alias-label-caption);font-size:11px}
.gx-warn{margin:0;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-state-warn-label);font-size:12px;line-height:18px}
.gx-error{padding:8px 10px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.gx-device-code{font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:20px;letter-spacing:2px;font-weight:600}
.gx-foot{margin:0;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px}
.gx-runway{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.gx-egress{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gx-egress-phase{font-size:11px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-secondary)}
.gx-egress-phase.is-ok{color:var(--dsw-alias-state-success-primary,#18a058)}
.gx-egress-phase.is-warn{color:var(--dsw-alias-state-warn-label,#d48806)}
.gx-egress-phase.is-error{color:var(--dsw-alias-state-error-primary,#d03050)}
.gx-risk-list{display:flex;flex-direction:column;gap:4px}
.gx-risk-row{display:flex;align-items:center;gap:8px;font-size:12px;line-height:18px;overflow-wrap:anywhere}
.gx-verify{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;display:flex;flex-direction:column;gap:6px}
.gx-verify-title{margin:0;font-size:12px;font-weight:600;line-height:18px}
.gx-verify-steps{margin:0;padding-inline-start:18px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.gx-verify-steps li{margin:2px 0}
.gx-alt-list{display:flex;flex-direction:column;gap:6px}
.gx-alt-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.gx-alt-name{flex:none;min-width:84px;font-weight:600;font-size:12px}
.gx-alt-base{flex:0 1 auto;overflow-wrap:anywhere}
.gx-alt-note{flex:1 1 180px;min-width:0}
.gx-alt-link{flex:none;font-size:12px}
.gx-models{display:flex;flex-direction:column;gap:2px}
.gx-model{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 8px;border-radius:10px}
.gx-model:hover{background:var(--dsw-alias-interactive-bg-hover)}
.gx-model.is-default{background:var(--dsw-alias-bg-layer-2)}
.gx-model-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.gx-model-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gx-model-name{font-weight:600}
.gx-model-desc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.gx-model-meta{display:flex;gap:12px;flex-wrap:wrap;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.gx-model-actions{flex:none;display:flex;gap:8px}
.gx-probe{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.gx-probe.is-error{color:var(--dsw-alias-state-error-primary)}
`

    const INJECT = ['slots', 'locale', 'connection']

    return {
      inject: INJECT,
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'gemini-guard: copy')
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = PACKAGE
          tag.textContent = STYLE
          document.head.append(tag)
          return () => tag.remove()
        }, 'gemini-guard: style')

        const rpc = createRpc(ctx.get('connection').rpc)
        const t = ctx.locale.bind(NS)
        // The section receives its own copy of `t` and the RPC caller; nothing
        // else crosses the slot boundary.
        const Section = props => h(SubscriptionSection, { ...props, rpc, t })

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'gemini-guard',
          order: 16,
          label: () => t('nav'),
          locale: NS,
        }, Section))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'gemini-guard',
        }, IconMark))
      },
    }
  },
})
