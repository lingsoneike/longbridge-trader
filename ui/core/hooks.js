// hooks — core/hooks
define('core/hooks', [], () => {
  function useFocusTrap(active = true) {
    const ref = React.useRef(null)
    const focusedOnce = React.useRef(false)
    React.useEffect(() => {
      const node = ref.current
      if (!node || typeof document === 'undefined') return undefined
      const previous = document.activeElement
      return () => {
        if (previous && typeof previous.focus === 'function') previous.focus()
      }
    }, [])
    React.useEffect(() => {
      if (!active) return undefined
      const node = ref.current
      if (!node || typeof document === 'undefined') return undefined
      const selector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      const focusables = () => Array.from(node.querySelectorAll(selector))
        .filter((el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true')
      if (!focusedOnce.current) {
        focusedOnce.current = true
        const first = focusables()[0]
        if (first) first.focus()
        else if (typeof node.focus === 'function') node.focus()
      }
      const onKeyDown = (event) => {
        if (event.key !== 'Tab') return
        const items = focusables()
        if (!items.length) {
          event.preventDefault()
          return
        }
        const head = items[0]
        const tail = items[items.length - 1]
        if (event.shiftKey && document.activeElement === head) {
          event.preventDefault()
          tail.focus()
        } else if (!event.shiftKey && document.activeElement === tail) {
          event.preventDefault()
          head.focus()
        }
      }
      node.addEventListener('keydown', onKeyDown)
      return () => node.removeEventListener('keydown', onKeyDown)
    }, [active])
    return ref
  }

  return { useFocusTrap }
})
