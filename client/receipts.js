// Only the Web/Desktop presentation changes. DSH owns the message, the original
// paragraph and the surrounding turn disclosure. Do not replace any of them.
export function installReceiptView(classify, locale, css) {
  const row = '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]'
  const tool = '[data-chat-flow-kind="tool-call"]'
  const settled = '[data-text-interaction-source]:not([data-markdown-variant]) > p'
  // Before the step commits, Markdown has no text-interaction source. Limit
  // preview to its direct paragraphs and recheck on settlement or interruption.
  const streaming = '[data-streaming="true"] > div > div:not([data-markdown-variant]) > p'
  const marked = 'p[data-dsh-stage-acp]'
  const toggle = 'button[data-dsh-stage-acp-toggle]'
  const style = document.createElement('style')
  style.id = 'dsh-stage-prose-acp'
  style.textContent = css
  document.head.append(style)

  function update(p, receipt) {
    const previous = p.previousElementSibling
    let button = previous?.matches(toggle) ? previous : null
    if (!receipt?.skipped) {
      button?.remove()
      if (receipt) p.dataset.dshStageAcp = 'success'
      else if (p.hasAttribute('data-dsh-stage-acp')) delete p.dataset.dshStageAcp
      return
    }
    if (!button) {
      button = document.createElement('button')
      button.type = 'button'
      button.dataset.dshStageAcpToggle = ''
      button.setAttribute('aria-expanded', 'false')
      // DSH reopens a completed turn if its process contains the focused element.
      // Preserve the composer's focus for pointer clicks, and keep keyboard access.
      button.onmousedown = event => { if (event.button === 0) event.preventDefault() }
      button.onclick = () => button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'))
      p.before(button)
    }
    p.dataset.dshStageAcp = 'overlap'
    const n = receipt.skipped
    const label = locale.getSnapshot().active.startsWith('zh')
      ? '上下文已压缩，跳过 ' + n + ' 个重叠区间'
      : 'Context compressed, skipped ' + n + ' overlapping range' + (n === 1 ? '' : 's')
    if (button.textContent !== label) button.textContent = label
  }

  // Markdown may join adjacent receipts. Leave the entire paragraph alone
  // if it also contains prose, formatting or any unrecognized warning.
  function notices(text) {
    let skipped = 0
    for (const line of text.trim().split('\n')) {
      const receipt = classify(line.trim())
      if (!receipt) return
      skipped += receipt.skipped
    }
    return { skipped }
  }

  function isIntermediate(step) {
    if (step.hasAttribute('data-turn-process-member')) return true
    // All replies and Verbose can keep responses outside the process. Require
    // a tool in this turn, either as a separate row or in the next group.
    const sibling = step.nextElementSibling
    const next = sibling?.matches('[data-step-process]')
      ? sibling.querySelector('[data-step-process-content] > [data-chat-flow-kind]')
      : sibling
    return next?.matches(tool) && step.dataset.chatTurn && step.dataset.chatTurn === next.dataset.chatTurn
  }

  function check(p) {
    if (!p.isConnected) return
    const step = p.closest('[data-chat-flow-kind]')
    const plain = step?.matches(row) && !p.childElementCount &&
      (p.matches(streaming) || (p.matches(settled) && isIntermediate(step)))
    update(p, plain ? notices(p.textContent) : undefined)
  }

  // A long streamed answer may append one paragraph at a time. Only revisit
  // an earlier paragraph if its text, eligibility or adjacent control changed.
  function candidate(p) {
    return p.hasAttribute('data-dsh-stage-acp') || p.firstChild?.data?.trimStart().startsWith('📦')
  }
  function collect(root, pending) {
    if (root?.nodeType !== 1) return
    if (root.tagName === 'P') {
      if (candidate(root)) pending.add(root)
    } else if (root.childElementCount) {
      for (const p of root.querySelectorAll('p')) if (candidate(p)) pending.add(p)
    }
  }
  function scan() {
    for (const p of document.querySelectorAll(row + ' p')) if (candidate(p)) check(p)
  }
  const observer = new MutationObserver(records => {
    const pending = new Set()
    function preceding(previous) {
      if (previous?.matches?.(row) && !previous.hasAttribute('data-turn-process-member')) collect(previous, pending)
    }
    for (const record of records) {
      if (record.type === 'characterData') {
        const p = record.target.parentElement
        if (p?.tagName === 'P' && candidate(p)) pending.add(p)
        continue
      }
      const el = record.target
      if (record.type === 'attributes') {
        collect(el, pending)
        if (record.attributeName === 'data-chat-flow-kind' || record.attributeName === 'data-chat-turn') {
          preceding((el.closest('[data-step-process]') ?? el).previousElementSibling)
        }
        continue
      }
      if (el.tagName === 'P') {
        collect(el, pending)
        continue
      }
      const previous = record.previousSibling
      // A removed warning can expose an unrelated success paragraph.
      // Only keep the control beside its own overlap notice.
      if (previous?.matches?.(toggle) && previous.nextElementSibling?.dataset.dshStageAcp !== 'overlap') {
        previous.remove()
      }
      if (record.nextSibling?.dataset?.dshStageAcp === 'overlap' && !record.nextSibling.previousElementSibling?.matches(toggle)) {
        pending.add(record.nextSibling)
      }
      preceding(previous)
      if (el.hasAttribute('data-step-process-content')) preceding(el.closest('[data-step-process]')?.previousElementSibling)
      for (const node of record.addedNodes) collect(node, pending)
    }
    pending.forEach(check)
  })
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true,
    attributeFilter: ['data-streaming', 'data-markdown-variant', 'data-text-interaction-source', 'data-chat-group-part', 'data-chat-flow-kind', 'data-chat-turn', 'data-turn-process-member'],
  })
  const unsubscribe = locale.subscribe(scan)
  scan()
  return () => {
    observer.disconnect()
    unsubscribe()
    document.querySelectorAll(toggle).forEach(button => button.remove())
    document.querySelectorAll(marked).forEach(p => delete p.dataset.dshStageAcp)
    style.remove()
  }
}
