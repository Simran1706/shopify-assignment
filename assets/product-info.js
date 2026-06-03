if (!customElements.get('product-info')) {
  customElements.define(
    'product-info',
    class ProductInfo extends HTMLElement {
      quantityInput = undefined;
      quantityForm = undefined;
      onVariantChangeUnsubscriber = undefined;
      cartUpdateUnsubscriber = undefined;
      abortController = undefined;
      pendingRequestUrl = null;
      preProcessHtmlCallbacks = [];
      postProcessHtmlCallbacks = [];

      constructor() {
        super();

        this.quantityInput = this.querySelector('.quantity__input');
      }

      connectedCallback() {
        this.initializeProductSwapUtility();

        this.onVariantChangeUnsubscriber = subscribe(
          PUB_SUB_EVENTS.optionValueSelectionChange,
          this.handleOptionValueChange.bind(this)
        );

        this.initQuantityHandlers();
        this.dispatchEvent(new CustomEvent('product-info:loaded', { bubbles: true }));
      }

      addPreProcessCallback(callback) {
        this.preProcessHtmlCallbacks.push(callback);
      }

      initQuantityHandlers() {
        if (!this.quantityInput) return;

        this.quantityForm = this.querySelector('.product-form__quantity');
        if (!this.quantityForm) return;

        this.setQuantityBoundries();
        if (!this.dataset.originalSection) {
          this.cartUpdateUnsubscriber = subscribe(PUB_SUB_EVENTS.cartUpdate, this.fetchQuantityRules.bind(this));
        }
      }

      disconnectedCallback() {
        this.onVariantChangeUnsubscriber();
        this.cartUpdateUnsubscriber?.();
      }

      initializeProductSwapUtility() {
        this.preProcessHtmlCallbacks.push((html) =>
          html.querySelectorAll('.scroll-trigger').forEach((element) => element.classList.add('scroll-trigger--cancel'))
        );
        this.postProcessHtmlCallbacks.push((newNode) => {
          window?.Shopify?.PaymentButton?.init();
          window?.ProductModel?.loadShopifyXR();
        });
      }

      handleOptionValueChange({ data: { event, target, selectedOptionValues } }) {
        if (!this.contains(event.target)) return;

        this.resetProductFormState();

        const productUrl = target.dataset.productUrl || this.pendingRequestUrl || this.dataset.url;
        this.pendingRequestUrl = productUrl;
        const shouldSwapProduct = this.dataset.url !== productUrl;
        const shouldFetchFullPage = this.dataset.updateUrl === 'true' && shouldSwapProduct;

        this.renderProductInfo({
          requestUrl: this.buildRequestUrlWithParams(productUrl, selectedOptionValues, shouldFetchFullPage),
          targetId: target.id,
          callback: shouldSwapProduct
            ? this.handleSwapProduct(productUrl, shouldFetchFullPage)
            : this.handleUpdateProductInfo(productUrl),
        });
      }

      resetProductFormState() {
        const productForm = this.productForm;
        productForm?.toggleSubmitButton(true);
        productForm?.handleErrorMessage();
      }

      handleSwapProduct(productUrl, updateFullPage) {
        return (html) => {
          this.productModal?.remove();

          const selector = updateFullPage ? "product-info[id^='MainProduct']" : 'product-info';
          const variant = this.getSelectedVariant(html.querySelector(selector));
          this.updateURL(productUrl, variant?.id);

          if (updateFullPage) {
            document.querySelector('head title').innerHTML = html.querySelector('head title').innerHTML;

            HTMLUpdateUtility.viewTransition(
              document.querySelector('main'),
              html.querySelector('main'),
              this.preProcessHtmlCallbacks,
              this.postProcessHtmlCallbacks
            );
          } else {
            HTMLUpdateUtility.viewTransition(
              this,
              html.querySelector('product-info'),
              this.preProcessHtmlCallbacks,
              this.postProcessHtmlCallbacks
            );
          }
        };
      }

      renderProductInfo({ requestUrl, targetId, callback }) {
        this.abortController?.abort();
        this.abortController = new AbortController();

        fetch(requestUrl, { signal: this.abortController.signal })
          .then((response) => response.text())
          .then((responseText) => {
            this.pendingRequestUrl = null;
            const html = new DOMParser().parseFromString(responseText, 'text/html');
            callback(html);
          })
          .then(() => {
            // set focus to last clicked option value
            document.querySelector(`#${targetId}`)?.focus();
          })
          .catch((error) => {
            if (error.name === 'AbortError') {
              console.log('Fetch aborted by user');
            } else {
              console.error(error);
            }
          });
      }

      getSelectedVariant(productInfoNode) {
        const selectedVariant = productInfoNode.querySelector('variant-selects [data-selected-variant]')?.innerHTML;
        return !!selectedVariant ? JSON.parse(selectedVariant) : null;
      }

      buildRequestUrlWithParams(url, optionValues, shouldFetchFullPage = false) {
        const params = [];

        !shouldFetchFullPage && params.push(`section_id=${this.sectionId}`);

        if (optionValues.length) {
          params.push(`option_values=${optionValues.join(',')}`);
        }

        return `${url}?${params.join('&')}`;
      }

      updateOptionValues(html) {
        const variantSelects = html.querySelector('variant-selects');
        if (variantSelects) {
          HTMLUpdateUtility.viewTransition(this.variantSelectors, variantSelects, this.preProcessHtmlCallbacks);
        }
      }

      handleUpdateProductInfo(productUrl) {
        return (html) => {
          const variant = this.getSelectedVariant(html);

          this.pickupAvailability?.update(variant);
          this.updateOptionValues(html);
          this.updateURL(productUrl, variant?.id);
          this.updateVariantInputs(variant?.id);
          this.filterMedia(variant);
          if (!variant) {
            this.setUnavailable();
            return;
          }
          this.updateMedia(html, variant?.featured_media?.id);
          const updateSourceFromDestination = (id, shouldHide = (source) => false) => {
            const source = html.getElementById(`${id}-${this.sectionId}`);
            const destination = this.querySelector(`#${id}-${this.dataset.section}`);
            if (source && destination) {
              destination.innerHTML = source.innerHTML;
              destination.classList.toggle('hidden', shouldHide(source));
            }
          };

          updateSourceFromDestination('price');
          updateSourceFromDestination('Sku', ({ classList }) => classList.contains('hidden'));
          updateSourceFromDestination('Inventory', ({ innerText }) => innerText === '');
          updateSourceFromDestination('Volume');
          updateSourceFromDestination('Price-Per-Item', ({ classList }) => classList.contains('hidden'));

          this.updateQuantityRules(this.sectionId, html);
          this.querySelector(`#Quantity-Rules-${this.dataset.section}`)?.classList.remove('hidden');
          this.querySelector(`#Volume-Note-${this.dataset.section}`)?.classList.remove('hidden');

          this.productForm?.toggleSubmitButton(
            html.getElementById(`ProductSubmitButton-${this.sectionId}`)?.hasAttribute('disabled') ?? true,
            window.variantStrings.soldOut
          );

          publish(PUB_SUB_EVENTS.variantChange, {
            data: {
              sectionId: this.sectionId,
              html,
              variant,
            },
          });
        };
      }

      updateVariantInputs(variantId) {
        this.querySelectorAll(
          `#product-form-${this.dataset.section}, #product-form-installment-${this.dataset.section}`
        ).forEach((productForm) => {
          const input = productForm.querySelector('input[name="id"]');
          input.value = variantId ?? '';
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }

      updateURL(url, variantId) {
        this.querySelector('share-button')?.updateUrl(
          `${window.shopUrl}${url}${variantId ? `?variant=${variantId}` : ''}`
        );

        if (this.dataset.updateUrl === 'false') return;
        window.history.replaceState({}, '', `${url}${variantId ? `?variant=${variantId}` : ''}`);
      }

      setUnavailable() {
        this.productForm?.toggleSubmitButton(true, window.variantStrings.unavailable);

        const selectors = ['price', 'Inventory', 'Sku', 'Price-Per-Item', 'Volume-Note', 'Volume', 'Quantity-Rules']
          .map((id) => `#${id}-${this.dataset.section}`)
          .join(', ');
        document.querySelectorAll(selectors).forEach(({ classList }) => classList.add('hidden'));
      }
     filterMedia(variant) {
        if (!variant || !variant.featured_media) {
          $('.product__media-list').addClass('hidden');
          $('.product__slider-main').addClass('hidden');
          $('.product__slider-main-0').removeClass('hidden');
          $('.product__slider-thmb').addClass('hidden');
          $('.product__slider-thmb-0').removeClass('hidden');
          return;
        }
        const altText = variant.featured_media.alt;
        if (!altText) {
          $('.product__slider-main').addClass('hidden');
          $('.product__slider-main-0').removeClass('hidden');
          $('.product__slider-thmb').addClass('hidden');
          $('.product__slider-thmb-0').removeClass('hidden');
          return;
        }
       const color = altText
        .split(' - ')
        .pop()
        .trim()
        .toLowerCase();
        console.log('Selected Color:', color);
        $('.product__media-list').addClass('hidden');
        $('.product__slider-main').addClass('hidden');
        $('.product__slider-thmb').addClass('hidden');
        $(`.product__slider-main[data-color="${color}"]`).removeClass('hidden');
        $(`.product__slider-thmb[data-color="${color}"]`).removeClass('hidden');
   
     }
      updateMedia(html, variantFeaturedMediaId) {
        if (!variantFeaturedMediaId) return;

        const mediaGallerySource = this.querySelector('media-gallery ul');
        const mediaGalleryDestination = html.querySelector(`media-gallery ul`);

        const refreshSourceData = () => {
          if (this.hasAttribute('data-zoom-on-hover')) enableZoomOnHover(2);
          const mediaGallerySourceItems = Array.from(mediaGallerySource.querySelectorAll('li[data-media-id]'));
          const sourceSet = new Set(mediaGallerySourceItems.map((item) => item.dataset.mediaId));
          const sourceMap = new Map(
            mediaGallerySourceItems.map((item, index) => [item.dataset.mediaId, { item, index }])
          );
          return [mediaGallerySourceItems, sourceSet, sourceMap];
        };

        if (mediaGallerySource && mediaGalleryDestination) {
          let [mediaGallerySourceItems, sourceSet, sourceMap] = refreshSourceData();
          const mediaGalleryDestinationItems = Array.from(
            mediaGalleryDestination.querySelectorAll('li[data-media-id]')
          );
          const destinationSet = new Set(mediaGalleryDestinationItems.map(({ dataset }) => dataset.mediaId));
          let shouldRefresh = false;

          // add items from new data not present in DOM
          for (let i = mediaGalleryDestinationItems.length - 1; i >= 0; i--) {
            if (!sourceSet.has(mediaGalleryDestinationItems[i].dataset.mediaId)) {
              mediaGallerySource.prepend(mediaGalleryDestinationItems[i]);
              shouldRefresh = true;
            }
          }

          // remove items from DOM not present in new data
          for (let i = 0; i < mediaGallerySourceItems.length; i++) {
            if (!destinationSet.has(mediaGallerySourceItems[i].dataset.mediaId)) {
              mediaGallerySourceItems[i].remove();
              shouldRefresh = true;
            }
          }

          // refresh
          if (shouldRefresh) [mediaGallerySourceItems, sourceSet, sourceMap] = refreshSourceData();

          // if media galleries don't match, sort to match new data order
          mediaGalleryDestinationItems.forEach((destinationItem, destinationIndex) => {
            const sourceData = sourceMap.get(destinationItem.dataset.mediaId);

            if (sourceData && sourceData.index !== destinationIndex) {
              mediaGallerySource.insertBefore(
                sourceData.item,
                mediaGallerySource.querySelector(`li:nth-of-type(${destinationIndex + 1})`)
              );

              // refresh source now that it has been modified
              [mediaGallerySourceItems, sourceSet, sourceMap] = refreshSourceData();
            }
          });
        }

        // set featured media as active in the media gallery
        this.querySelector(`media-gallery`)?.setActiveMedia?.(
          `${this.dataset.section}-${variantFeaturedMediaId}`,
          true
        );

        // update media modal
        const modalContent = this.productModal?.querySelector(`.product-media-modal__content`);
        const newModalContent = html.querySelector(`product-modal .product-media-modal__content`);
        if (modalContent && newModalContent) modalContent.innerHTML = newModalContent.innerHTML;
      }

      setQuantityBoundries() {
        const data = {
          cartQuantity: this.quantityInput.dataset.cartQuantity ? parseInt(this.quantityInput.dataset.cartQuantity) : 0,
          min: this.quantityInput.dataset.min ? parseInt(this.quantityInput.dataset.min) : 1,
          max: this.quantityInput.dataset.max ? parseInt(this.quantityInput.dataset.max) : null,
          step: this.quantityInput.step ? parseInt(this.quantityInput.step) : 1,
        };

        let min = data.min;
        const max = data.max === null ? data.max : data.max - data.cartQuantity;
        if (max !== null) min = Math.min(min, max);
        if (data.cartQuantity >= data.min) min = Math.min(min, data.step);

        this.quantityInput.min = min;

        if (max) {
          this.quantityInput.max = max;
        } else {
          this.quantityInput.removeAttribute('max');
        }
        this.quantityInput.value = min;

        publish(PUB_SUB_EVENTS.quantityUpdate, undefined);
      }

      fetchQuantityRules() {
        const currentVariantId = this.productForm?.variantIdInput?.value;
        if (!currentVariantId) return;

        this.querySelector('.quantity__rules-cart .loading__spinner').classList.remove('hidden');
        return fetch(`${this.dataset.url}?variant=${currentVariantId}&section_id=${this.dataset.section}`)
          .then((response) => response.text())
          .then((responseText) => {
            const html = new DOMParser().parseFromString(responseText, 'text/html');
            this.updateQuantityRules(this.dataset.section, html);
          })
          .catch((e) => console.error(e))
          .finally(() => this.querySelector('.quantity__rules-cart .loading__spinner').classList.add('hidden'));
      }

      updateQuantityRules(sectionId, html) {
        if (!this.quantityInput) return;
        this.setQuantityBoundries();

        const quantityFormUpdated = html.getElementById(`Quantity-Form-${sectionId}`);
        const selectors = ['.quantity__input', '.quantity__rules', '.quantity__label'];
        for (let selector of selectors) {
          const current = this.quantityForm.querySelector(selector);
          const updated = quantityFormUpdated.querySelector(selector);
          if (!current || !updated) continue;
          if (selector === '.quantity__input') {
            const attributes = ['data-cart-quantity', 'data-min', 'data-max', 'step'];
            for (let attribute of attributes) {
              const valueUpdated = updated.getAttribute(attribute);
              if (valueUpdated !== null) {
                current.setAttribute(attribute, valueUpdated);
              } else {
                current.removeAttribute(attribute);
              }
            }
          } else {
            current.innerHTML = updated.innerHTML;
            if (selector === '.quantity__label') {
              const updatedAriaLabelledBy = updated.getAttribute('aria-labelledby');
              if (updatedAriaLabelledBy) {
                current.setAttribute('aria-labelledby', updatedAriaLabelledBy);
                // Update the referenced visually hidden element
                const labelId = updatedAriaLabelledBy;
                const currentHiddenLabel = document.getElementById(labelId);
                const updatedHiddenLabel = html.getElementById(labelId);
                if (currentHiddenLabel && updatedHiddenLabel) {
                  currentHiddenLabel.textContent = updatedHiddenLabel.textContent;
                }
              }
            }
          }
        }
      }

      get productForm() {
        return this.querySelector(`product-form`);
      }

      get productModal() {
        return document.querySelector(`#ProductModal-${this.dataset.section}`);
      }

      get pickupAvailability() {
        return this.querySelector(`pickup-availability`);
      }

      get variantSelectors() {
        return this.querySelector('variant-selects');
      }

      get relatedProducts() {
        const relatedProductsSectionId = SectionId.getIdForSection(
          SectionId.parseId(this.sectionId),
          'related-products'
        );
        return document.querySelector(`product-recommendations[data-section-id^="${relatedProductsSectionId}"]`);
      }

      get quickOrderList() {
        const quickOrderListSectionId = SectionId.getIdForSection(
          SectionId.parseId(this.sectionId),
          'quick_order_list'
        );
        return document.querySelector(`quick-order-list[data-id^="${quickOrderListSectionId}"]`);
      }

      get sectionId() {
        return this.dataset.originalSection || this.dataset.section;
      }
    }
  );
}
$(document).ready(function () {

  var DESKTOP_BP = window.matchMedia('(min-width: 750px)');

  // Registry: color -> resetToFirst(), used by MutationObserver on variant change
  var galleryRegistry = {};

  function initGalleryPair(mainEl, thumbEl) {
    var isDesktop = DESKTOP_BP.matches;

    // ── Thumbnail Swiper (vertical desktop / horizontal mobile) ───────────
    var thumbSwiper = thumbEl ? new Swiper(thumbEl, {
      direction: isDesktop ? 'vertical' : 'horizontal',
      slidesPerView: 4,
      spaceBetween: isDesktop ? 15 : 10,
      watchSlidesProgress: true,
      freeMode: true,
      navigation: {
        nextEl: thumbEl ? thumbEl.querySelector('.product-thumbs-next') : null,
        prevEl: thumbEl ? thumbEl.querySelector('.product-thumbs-prev') : null,
      },
    }) : null;

    // ── Main Swiper ───────────────────────────────────────────────────────
    // Desktop: disabled (we control via is-active class)
    // Mobile:  enabled with touch + arrow navigation
    var mainSwiper = new Swiper(mainEl, {
      enabled: !isDesktop,
      spaceBetween: 1,
      speed: 400,

      pagination: {
        el: mainEl.querySelector('.swiper-pagination'),
        clickable: true,
      },

      on: {
        slideChange: function () {
          if (DESKTOP_BP.matches) return;

          var activeSlide = mainSlides[this.activeIndex];
          if (activeSlide) syncThumb(activeSlide.dataset.mediaId);
        },
      },
    });

    var mainSlides = Array.from(mainEl.querySelectorAll('.swiper-slide[data-media-id]'));
    var thumbSlides = thumbEl ? Array.from(thumbEl.querySelectorAll('.swiper-slide[data-target]')) : [];

    // ── Sync only the thumbnail strip (no main-slide change) ─────────────
    function syncThumb(mediaId) {
      if (!thumbEl) return;
      thumbSlides.forEach(function (sl) {
        sl.classList.remove('swiper-slide-thumb-active');
        var btn = sl.querySelector('button.thumbnail');
        if (btn) btn.removeAttribute('aria-current');
      });
      var idx = thumbSlides.findIndex(function (sl) { return sl.dataset.target === mediaId; });
      if (idx !== -1) {
        thumbSlides[idx].classList.add('swiper-slide-thumb-active');
        var btn = thumbSlides[idx].querySelector('button.thumbnail');
        if (btn) btn.setAttribute('aria-current', 'true');
        if (thumbSwiper && !thumbSwiper.destroyed) thumbSwiper.slideTo(idx);
      }
    }

    // ── Activate a slide by mediaId (desktop: move is-active class) ───────
    function activateByMediaId(mediaId) {
      if (DESKTOP_BP.matches) {
        // Desktop: show/hide via is-active
        mainSlides.forEach(function (sl) { sl.classList.remove('is-active'); });
        var target = mainSlides.find(function (sl) { return sl.dataset.mediaId === mediaId; });
        if (target) target.classList.add('is-active');
      } else {
        // Mobile: slide Swiper to the matching index
        var idx = mainSlides.findIndex(function (sl) { return sl.dataset.mediaId === mediaId; });
        if (idx !== -1 && mainSwiper && !mainSwiper.destroyed) mainSwiper.slideTo(idx);
      }
      syncThumb(mediaId);
    }

    // ── Reset to first slide (called on variant change) ───────────────────
    function resetToFirst() {
      if (!mainSlides.length) return;
      // Re-read isDesktop at call time (may have resized)
      if (DESKTOP_BP.matches) {
        mainSlides.forEach(function (sl) { sl.classList.remove('is-active'); });
        mainSlides[0].classList.add('is-active');
      } else {
        if (mainSwiper && !mainSwiper.destroyed) mainSwiper.slideTo(0);
      }
      syncThumb(mainSlides[0].dataset.mediaId);
    }

    // ── Desktop arrow buttons (Swiper nav disabled on desktop) ───────────
    var prevBtn = mainEl.querySelector('.product-thumb-prev');
    var nextBtn = mainEl.querySelector('.product-thumb-next');

    function getDesktopActiveIdx() {
      return mainSlides.findIndex(function (sl) { return sl.classList.contains('is-active'); });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (DESKTOP_BP.matches) {
          // Desktop: move is-active class
          var cur = getDesktopActiveIdx();
          var next = (cur + 1) >= mainSlides.length ? 0 : cur + 1;
          activateByMediaId(mainSlides[next].dataset.mediaId);
        } else {
          // Mobile: let Swiper slide, then sync thumbnail via slideChange event
          if (mainSwiper && !mainSwiper.destroyed) mainSwiper.slideNext();
        }
      });
    }
    if (prevBtn) {
      prevBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (DESKTOP_BP.matches) {
          // Desktop: move is-active class
          var cur = getDesktopActiveIdx();
          var prev = (cur - 1) < 0 ? mainSlides.length - 1 : cur - 1;
          activateByMediaId(mainSlides[prev].dataset.mediaId);
        } else {
          // Mobile: let Swiper slide, then sync thumbnail via slideChange event
          if (mainSwiper && !mainSwiper.destroyed) mainSwiper.slidePrev();
        }
      });
    }

    // ── Thumbnail click → activate matching main image ────────────────────
    thumbSlides.forEach(function (thumbSlide) {
      var btn = thumbSlide.querySelector('button.thumbnail');
      if (!btn) return;
      btn.addEventListener('click', function () {
        var mediaId = thumbSlide.dataset.target;
        if (mediaId) activateByMediaId(mediaId);
      });
    });

    // ── Set initial active state on load ──────────────────────────────────
    var initialActive = mainSlides.find(function (sl) { return sl.classList.contains('is-active'); });
    var startMediaId = initialActive ? initialActive.dataset.mediaId
                      : (mainSlides[0] ? mainSlides[0].dataset.mediaId : null);
    if (startMediaId) {
      // Ensure is-active is set correctly on desktop
      if (DESKTOP_BP.matches) {
        mainSlides.forEach(function (sl) { sl.classList.remove('is-active'); });
        var startSlide = mainSlides.find(function (sl) { return sl.dataset.mediaId === startMediaId; });
        if (startSlide) startSlide.classList.add('is-active');
      }
      syncThumb(startMediaId);
    }

    // ── Resize: re-init if crossing the 750px breakpoint ─────────────────
    DESKTOP_BP.addEventListener('change', function () {
      // Destroy and re-create both swipers for the new mode
      if (thumbSwiper && !thumbSwiper.destroyed) thumbSwiper.destroy(true, true);
      if (mainSwiper && !mainSwiper.destroyed) mainSwiper.destroy(true, true);
      initGalleryPair(mainEl, thumbEl);
    });

    // ── Register for variant-change reset ─────────────────────────────────
    var color = mainEl.dataset.color;
    if (color) galleryRegistry[color] = { resetToFirst: resetToFirst };
  }

  // ── Pair and init all slider pairs ────────────────────────────────────────
  var allMainEls  = Array.from(document.querySelectorAll('.product__slider-main'));
  var allThumbEls = Array.from(document.querySelectorAll('.product__slider-thmb'));
  var pairedThumbs = [];

  // First: pair by data-color (variant sliders)
  allMainEls.forEach(function (mainEl) {
    var color = mainEl.dataset.color;
    if (!color) return;
    var thumbEl = allThumbEls.find(function (t) {
      return t.dataset.color === color && pairedThumbs.indexOf(t) === -1;
    });
    if (thumbEl) pairedThumbs.push(thumbEl);
    initGalleryPair(mainEl, thumbEl || null);
  });

  // Second: pair remaining by index (product-data sliders)
  var unpaired      = allMainEls.filter(function (m) { return !m.dataset.color; });
  var unpairedThumbs = allThumbEls.filter(function (t) { return pairedThumbs.indexOf(t) === -1; });
  unpaired.forEach(function (mainEl, i) {
    initGalleryPair(mainEl, unpairedThumbs[i] || null);
  });

  // ── MutationObserver: reset slider when variant change reveals it ─────────
  var observer = new MutationObserver(function (mutations) {
    mutations.forEach(function (mutation) {
      if (mutation.type !== 'attributes' || mutation.attributeName !== 'class') return;
      var el = mutation.target;
      if (!el.classList.contains('product__slider-main')) return;
      if (el.classList.contains('hidden')) return; // being hidden, not shown

      var color = el.dataset.color;
      if (color && galleryRegistry[color]) {
        setTimeout(function () {
          galleryRegistry[color].resetToFirst();
        }, 50);
      }
    });
  });

  allMainEls.forEach(function (mainEl) {
    observer.observe(mainEl, { attributes: true });
  });

});
document.addEventListener('click', function(e){
  if(e.target.classList.contains('quote-popup__overlay')){
    document.getElementById('quote-popup').classList.remove('active');
  }
});