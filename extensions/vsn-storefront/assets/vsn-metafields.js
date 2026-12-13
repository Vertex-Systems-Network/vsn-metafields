(() => {
  if (window.vsnMetafieldsInitialized) return;
  window.vsnMetafieldsInitialized = true;
  // Block ownership is independent of shared, in-flight section transport.
  const pending = new Map();
  const sections = new Map();
  // Support theme events carrying Shopify's numeric IDs or resource-scoped GIDs.
  function canonicalId(value, resource) {
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)) return null;
    const text = String(value);
    if (/^[1-9]\d*$/.test(text)) return text;
    const match = new RegExp('^gid://shopify/' + resource + '/([1-9]\\d*)$').exec(text);
    return match?.[1] || null;
  }
  function selection(event) {
    const form = event.target?.closest?.('form[action*="/cart/add"]');
    const rawProduct = event.detail?.product?.id ??
      event.detail?.variant?.product_id ?? form?.dataset?.productId;
    const product = rawProduct == null ? null : canonicalId(rawProduct, 'Product');
    if (rawProduct != null && !product) return null;
    if (event.detail && Object.prototype.hasOwnProperty.call(event.detail, 'variant')) {
      return { variant: canonicalId(event.detail.variant?.id, 'ProductVariant'), product };
    }
    const variantInput = form?.querySelector('[name="id"]');
    const rawVariant = variantInput ? variantInput.value :
      new URL(location.href).searchParams.get('variant');
    const variant = canonicalId(rawVariant, 'ProductVariant');
    if (!variant && !variantInput) return null;
    return { variant, product };
  }
  function eligibleBlocks(product) {
    return [...document.querySelectorAll('[data-vsn-source="variant"]')].filter(block => {
      // Theme form events apply only to the product page's own product, not product overrides.
      return block.dataset.vsnTrack === 'true' && (!product || String(product) === block.dataset.vsnProduct);
    });
  }
  function current(token) {
    return pending.get(token.id) === token;
  }
  function matches(token, node, isResponse = false) {
    return node?.id === token.id && node.dataset.vsnSource === 'variant' &&
      node.dataset.vsnTrack === 'true' && node.dataset.vsnSection === token.section &&
      node.dataset.vsnProduct === token.product &&
      (!isResponse || node.dataset.vsnVariant === token.variant);
  }
  function retire(request) {
    if (!request.active) return;
    request.active = false;
    clearTimeout(request.timeout);
    if (sections.get(request.key) === request) sections.delete(request.key);
  }
  function release(token) {
    if (!current(token)) return;
    pending.delete(token.id);
    clearTimeout(token.timer);
    token.block.removeAttribute('aria-busy');
    const request = token.request;
    if (request) {
      request.consumers.delete(token);
      if (!request.consumers.size && request.active) {
        retire(request);
        request.controller.abort();
      }
    }
  }
  function complete(request, page) {
    if (!request.active) return;
    retire(request);
    for (const token of [...request.consumers]) {
      if (!current(token)) continue;
      const block = token.block;
      try {
        if (!block.isConnected || !matches(token, block)) continue;
        const next = page?.getElementById(token.id);
        if (matches(token, next, true)) block.replaceWith(next);
        else block.hidden = true;
      } catch {
        // A failed replacement in one consumer must not block its siblings.
        if (block.isConnected) block.hidden = true;
      } finally {
        release(token);
      }
    }
    request.consumers.clear();
  }
  async function fetchSection(request, url) {
    const controller = request.controller;
    try {
      const response = await fetch(url, { signal: controller.signal, credentials: 'same-origin' });
      if (!response.ok) throw Error('Section unavailable');
      const markup = await response.text();
      if (!request.active || controller.signal.aborted) return;
      const page = new DOMParser().parseFromString(markup, 'text/html');
      complete(request, page);
    } catch {
      complete(request, null);
    }
  }
  function begin(token, url) {
    if (!current(token)) return;
    token.timer = undefined;
    if (!token.block.isConnected || !matches(token, token.block) ||
        (token.block.dataset.vsnVariant === token.variant && !token.block.hidden)) {
      release(token);
      return;
    }
    let request = sections.get(token.key);
    const fresh = !request;
    if (fresh) {
      request = { key: token.key, active: true, controller: new AbortController(), consumers: new Set() };
      sections.set(token.key, request);
      request.timeout = setTimeout(() => {
        complete(request, null);
        request.controller.abort();
      }, 8000);
    }
    token.request = request;
    request.consumers.add(token);
    token.block.setAttribute('aria-busy', 'true');
    if (fresh) fetchSection(request, url);
  }
  const schedule = event => {
    const next = selection(event);
    if (!next) return;
    const blocks = eligibleBlocks(next.product);
    if (!blocks.length) return;
    // Unscoped events must not update unrelated products.
    if (!next.product && new Set(blocks.map(block => block.dataset.vsnProduct)).size > 1) return;
    // Release detached consumers immediately when the theme swaps sections.
    for (const token of pending.values()) {
      if (!token.block.isConnected || !matches(token, token.block)) release(token);
    }
    for (const block of blocks) {
      const previous = pending.get(block.id);
      if (next.variant === null) {
        if (previous) release(previous);
        block.hidden = true;
        continue;
      }
      const url = new URL(location.href);
      url.searchParams.set('variant', String(next.variant));
      url.searchParams.set('section_id', block.dataset.vsnSection);
      // Include the actual page URL and product so other product forms,
      // sections and locale/market query contexts never share responses.
      const key = JSON.stringify([url.href, block.dataset.vsnProduct]);
      if (previous && previous.block === block && previous.key === key) continue;
      if (previous) release(previous);
      if (block.dataset.vsnVariant !== next.variant) block.hidden = true;
      if (block.dataset.vsnVariant === next.variant && !block.hidden) continue;
      const token = { id: block.id, block, key, variant: next.variant,
        section: block.dataset.vsnSection, product: block.dataset.vsnProduct };
      pending.set(block.id, token);
      token.timer = setTimeout(() => begin(token, url), 80);
    }
  };
  document.addEventListener('change', event => { if (event.target.closest?.('form[action*="/cart/add"]')) schedule(event); });
  document.addEventListener('variant:change', schedule);
  document.addEventListener('product:variant-change', schedule);
})();
