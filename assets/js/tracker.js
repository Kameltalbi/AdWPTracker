/**
 * AdWPtracker - Advanced Tracking Script
 * Handles impression and click tracking with cache compatibility
 */

(function() {
    'use strict';
    
    
    /**
     * Send AJAX request
     */
    function sendAjax(action, data, callback, retried) {
        // Check if adwptrackerData is available
        if (typeof adwptrackerData === 'undefined' || !adwptrackerData.ajax_url || !adwptrackerData.nonce) {
            if (window.console) {
                console.error('AdWPtracker: Tracking data not available');
            }
            return;
        }
        
        const formData = new FormData();
        formData.append('action', action);
        formData.append('nonce', adwptrackerData.nonce);
        
        for (const key in data) {
            if (data.hasOwnProperty(key)) {
                formData.append(key, data[key]);
            }
        }
        
        fetch(adwptrackerData.ajax_url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            body: formData
        })
        .then(function(response) {
            return response.text().then(function(body) {
                if (!retried && (body === '-1' || response.status === 403)) {
                    return refreshTrackingNonce().then(function(refreshed) {
                        if (!refreshed) {
                            return;
                        }
                        sendAjax(action, data, callback, true);
                    });
                }

                var parsed = {};
                try {
                    parsed = JSON.parse(body);
                } catch (error) {
                    parsed = { success: false };
                }
                if (callback) {
                    callback(parsed);
                }
            });
        })
        .catch(error => {
            if (window.console && adwptrackerData.debug === '1') {
                console.error('AdWPtracker tracking error:', error);
            }
        });
    }

    var nonceRefresh = null;

    function refreshTrackingNonce() {
        if (nonceRefresh) {
            return nonceRefresh;
        }

        var formData = new FormData();
        formData.append('action', 'adwptracker_refresh_nonce');
        nonceRefresh = fetch(adwptrackerData.ajax_url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            body: formData
        })
        .then(function(response) { return response.json(); })
        .then(function(payload) {
            nonceRefresh = null;
            if (payload && payload.success && payload.data && payload.data.nonce) {
                adwptrackerData.nonce = payload.data.nonce;
                return true;
            }
            return false;
        })
        .catch(function() {
            nonceRefresh = null;
            return false;
        });

        return nonceRefresh;
    }

    function isTrackingEnabled() {
        return typeof adwptrackerData !== 'undefined' && adwptrackerData.tracking_enabled === '1';
    }

    // Zone markup uses .adwptracker-ad. Direct shortcodes use .adwptracker-single-ad
    // and often have no display zone. Both must be eligible for one impression.
    var AD_SELECTOR = '.adwptracker-ad, .adwptracker-single-ad';

    function eachAd(callback) {
        document.querySelectorAll(AD_SELECTOR).forEach(callback);
    }

    function isAdElement(node) {
        return !!(node && node.classList && (
            node.classList.contains('adwptracker-ad') ||
            node.classList.contains('adwptracker-single-ad')
        ));
    }

    function isHalfVisible(entry) {
        return !!(entry && entry.isIntersecting && (entry.intersectionRatio || 0) >= 0.5);
    }

    function isFullyInViewport(el) {
        var rect = el.getBoundingClientRect();
        var viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
        var viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
        return rect.width > 0 &&
            rect.height > 0 &&
            rect.top >= 0 &&
            rect.left >= 0 &&
            rect.bottom <= viewportHeight &&
            rect.right <= viewportWidth;
    }
    
    /**
     * Track impression. A missing zone is stored as 0.
     * Visibility stays at 50% of the creative.
     */
    function trackImpression(adElement) {
        var adId = adElement.getAttribute('data-ad-id');
        var zoneId = adElement.getAttribute('data-zone-id');

        if (!zoneId) {
            zoneId = '0';
        }
        
        if (!isTrackingEnabled() || !adId || adElement.dataset.adwptImpressionTracked === '1') {
            return;
        }

        adElement.dataset.adwptImpressionTracked = '1';
        
        sendAjax('adwptracker_track_impression', {
            ad_id: adId,
            zone_id: zoneId
        }, function(response) {
            if (response.success) {
                // Impression tracked successfully
            }
        });
    }
    
    /**
     * Track click. An empty zone is sent as 0. The string "0" already
     * passed the old guard, which is why zoneless shortcodes have clicks.
     */
    function trackClick(event, linkElement) {
        var adId = linkElement.getAttribute('data-ad-id');
        var zoneId = linkElement.getAttribute('data-zone-id');

        if (!zoneId) {
            zoneId = '0';
        }
        
        if (!isTrackingEnabled() || !adId) {
            return;
        }
        
        sendAjax('adwptracker_track_click', {
            ad_id: adId,
            zone_id: zoneId
        }, function() {});
    }
    
    /**
     * Setup impression tracking using IntersectionObserver
     */
    function setupImpressionTracking() {
        // Check if IntersectionObserver is supported
        if ('IntersectionObserver' in window) {
            const observer = new IntersectionObserver(function(entries) {
                entries.forEach(function(entry) {
                    if (!isHalfVisible(entry)) {
                        return;
                    }
                    trackImpression(entry.target);
                    observer.unobserve(entry.target);
                });
            }, {
                threshold: 0.5,
                rootMargin: '0px'
            });
            
            eachAd(function(ad) {
                if (ad.dataset.adwptImpressionTracked === '1') {
                    return;
                }
                observer.observe(ad);
            });
        } else {
            // Fallback for browsers without IntersectionObserver
            setupFallbackImpressionTracking();
        }
    }
    
    /**
     * Fallback impression tracking for older browsers
     */
    var fallbackBound = false;

    function setupFallbackImpressionTracking() {
        function checkVisibility() {
            eachAd(function(ad) {
                if (isFullyInViewport(ad)) {
                    trackImpression(ad);
                }
            });
        }

        if (!fallbackBound) {
            fallbackBound = true;
            var ticking = false;
            function onScroll() {
                if (!ticking) {
                    window.requestAnimationFrame(function() {
                        checkVisibility();
                        ticking = false;
                    });
                    ticking = true;
                }
            }

            window.addEventListener('scroll', onScroll, {passive: true});
            window.addEventListener('resize', onScroll, {passive: true});
        }

        checkVisibility();
    }
    
    /**
     * Setup click tracking
     */
    function setupClickTracking() {
        // Use event delegation for better performance
        document.addEventListener('click', function(event) {
            const target = event.target;
            const link = target.closest('.adwptracker-link');
            
            if (link) {
                trackClick(event, link);
            }
        }, false);
    }
    
    /**
     * Initialize tracking for dynamically loaded content
     * Compatible with Elementor, AJAX, and page builders
     */
    function setupMutationObserver() {
        // Check if MutationObserver is supported
        if ('MutationObserver' in window) {
            const observer = new MutationObserver(function(mutations) {
                let shouldReinitialize = false;
                
                mutations.forEach(function(mutation) {
                    if (mutation.addedNodes.length) {
                        mutation.addedNodes.forEach(function(node) {
                            if (node.nodeType === 1) { // ELEMENT_NODE
                                if (isAdElement(node)) {
                                    shouldReinitialize = true;
                                } else if (node.querySelector && node.querySelector(AD_SELECTOR)) {
                                    shouldReinitialize = true;
                                }
                            }
                        });
                    }
                });
                
                if (shouldReinitialize) {
                    // Reinitialize tracking for new elements
                    setupImpressionTracking();
                }
            });
            
            // Observe the entire body for changes
            observer.observe(document.body, {
                childList: true,
                subtree: true
            });
        }
    }
    
    /**
     * Initialize all tracking
     */
    function init() {
        if (!isTrackingEnabled()) {
            return;
        }

        function start() {
            setupImpressionTracking();
            setupClickTracking();
            setupMutationObserver();
        }

        // Click listeners are bound once. Impression visibility stays at 50%.
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', start);
        } else {
            start();
        }

        // Reinitialize on Elementor preview refresh
        if (typeof elementorFrontend !== 'undefined') {
            elementorFrontend.hooks.addAction('frontend/element_ready/global', function() {
                setTimeout(function() {
                    setupImpressionTracking();
                }, 100);
            });
        }
    }
    
    // Start initialization
    init();
    
})();
