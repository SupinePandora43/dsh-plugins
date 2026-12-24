window.__ModuleLoader__.load({
  id: '@supinepandora43/dsh-mobile-enter-newline',
  factory() {
    // Pure DOM behavior: no service or Harness Client package dependencies.
    // The composer's Enter-submit lives in the Lexical keymap of
    // dsh-client-ui-conversation and the queue dock's edit field saves on
    // Enter in its own InlineEditor handler; this module never imports
    // either, it only observes keyboard events at the document capture
    // phase.

    // Mirrors the app's own mobile check: mobile UA, or iPadOS reporting the
    // desktop Mac UA with touch points. Cached after the first probe.
    let mobileCache;
    function isMobileDevice() {
      if (mobileCache === undefined) {
        const { userAgent, platform, maxTouchPoints } = navigator;
        mobileCache = /Android|iPhone|iPad|iPod/i.test(userAgent)
          || (platform === 'MacIntel' && maxTouchPoints > 1);
      }
      return mobileCache;
    }

    // The Lexical composer root carries data-composer-input; it is only a
    // live editor while contentEditable is set (the no-session workspace
    // trigger renders the same div inert and has no submit path).
    function composerRootOf(target) {
      if (!(target instanceof Element)) return null;
      const el = target.closest('[data-composer-input]');
      return el !== null && el.isContentEditable ? el : null;
    }

    // The queue dock edits a queued message in the shared InlineEditor: a
    // plain textarea whose own keydown saves on plain Enter and breaks the
    // line on Shift+Enter. The same shadow routes mobile Enter through the
    // break path there too.
    function queueEditorOf(target) {
      if (!(target instanceof Element)) return null;
      return target.tagName === 'TEXTAREA' && target.closest('[data-queue-dock]') !== null
        ? target
        : null;
    }

    function apply(ctx) {
      // IME safety, mirroring the composer keymap: never touch an Enter that
      // belongs to a composition (candidate confirm/pick) or the browser is
      // still processing one. compositionend gets the same short tail the
      // keymap uses, because some engines deliver the closing keydown late.
      let composing = false;
      let composingUntil = 0;

      function onCompositionStart() {
        composing = true;
      }
      function onCompositionEnd() {
        composing = false;
        composingUntil = Date.now() + 10;
      }

      function onKeydown(event) {
        // Intercept the Enter keyboard key press itself (keydown), not the
        // newline text a soft keyboard may write: keyboards that only emit
        // beforeinput never reach the submit path, so there is nothing to
        // disable there.
        if (event.key !== 'Enter') return;
        // Accelerated send (Ctrl/Cmd+Enter) and other modifier chords keep
        // their existing meaning.
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        // IME guard: isComposing, the legacy keyCode 229 processing
        // sentinel, or the composition tail.
        if (composing && !event.isComposing && event.keyCode !== 229) {
          // The event itself says no composition is active; clear the
          // sticky flag in case compositionend was never delivered (IME
          // killed or focus lost mid-composition), so the feature cannot
          // stay permanently disabled until reload.
          composing = false;
        }
        if (event.isComposing || event.keyCode === 229 || composing
          || Date.now() < composingUntil) return;
        if (!isMobileDevice()) return;
        if (composerRootOf(event.target) === null && queueEditorOf(event.target) === null) return;
        try {
          // Shadow the shiftKey property so this event flows through the
          // target's existing Shift+Enter path instead of its Enter-submit
          // path. In the composer the keymap's KEY_ENTER_COMMAND handler
          // sees shiftKey true, returns without submitting, and the
          // plain-text default inserts a line break (preventDefault +
          // INSERT_LINE_BREAK on Android Chrome; the native beforeinput
          // break on iOS Safari). In the queue dock the InlineEditor's own
          // handler sees shiftKey true and skips the save, and the
          // textarea's default inserts the line break. Nothing reads
          // getModifierState('Shift'), and the event is left otherwise
          // untouched, so it still reaches the Lexical root listener and
          // the shortcut system.
          Object.defineProperty(event, 'shiftKey', { value: true, configurable: true });
        } catch (err) {
          // Engine refused the shadow (property not configurable): leave the
          // event untouched; the composer keeps its stock behavior.
        }
      }

      ctx.effect(() => {
        const options = { capture: true };
        document.addEventListener('keydown', onKeydown, options);
        document.addEventListener('compositionstart', onCompositionStart, options);
        document.addEventListener('compositionend', onCompositionEnd, options);
        return () => {
          document.removeEventListener('keydown', onKeydown, options);
          document.removeEventListener('compositionstart', onCompositionStart, options);
          document.removeEventListener('compositionend', onCompositionEnd, options);
        };
      }, 'mobile-enter-newline: document listeners');
    }

    return { apply };
  },
});
