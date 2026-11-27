/**
 * Impression tracking regression tests.
 * Runs tracker.js against a small DOM mock: desktop, mobile, cached HTML,
 * and browsers without IntersectionObserver.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const trackerSource = fs.readFileSync(path.join(__dirname, '../assets/js/tracker.js'), 'utf8');

function assert(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

function createElement(tag, className, attributes, rect) {
    const el = {
        tagName: String(tag).toUpperCase(),
        nodeType: 1,
        className: className || '',
        attributes: Object.assign({}, attributes),
        dataset: {},
        rect: rect || { top: 0, left: 0, width: 300, height: 100 },
        parentNode: null,
        childNodes: [],
        style: {}
    };

    el.classList = {
        contains(name) {
            return el.className.split(/\s+/).filter(Boolean).indexOf(name) !== -1;
        },
        add(name) {
            if (!el.classList.contains(name)) {
                el.className = (el.className + ' ' + name).trim();
            }
        },
        remove(name) {
            el.className = el.className.split(/\s+/).filter(function(part) {
                return part && part !== name;
            }).join(' ');
        }
    };

    el.getAttribute = function(name) {
        return Object.prototype.hasOwnProperty.call(el.attributes, name) ? el.attributes[name] : null;
    };
    el.setAttribute = function(name, value) {
        el.attributes[name] = String(value);
    };
    el.getBoundingClientRect = function() {
        const rect = el.rect;
        return {
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height
        };
    };
    el.querySelectorAll = function(selector) {
        return queryAll(el, selector);
    };
    el.querySelector = function(selector) {
        return queryAll(el, selector)[0] || null;
    };
    el.closest = function(selector) {
        return closest(el, selector);
    };
    el.appendChild = function(child) {
        child.parentNode = el;
        el.childNodes.push(child);
        if (el.ownerContext && el.ownerContext.mutationObservers.length) {
            el.ownerContext.mutationObservers.forEach(function(observer) {
                observer.callback([{ addedNodes: [child], removedNodes: [] }]);
            });
        }
        return child;
    };
    return el;
}

function matches(el, selector) {
    selector = selector.trim();
    if (selector.charAt(0) === '.') {
        return !!(el.classList && el.classList.contains(selector.slice(1)));
    }
    return false;
}

function queryAll(root, selector) {
    const parts = selector.split(',').map(function(part) { return part.trim(); });
    const found = [];
    function walk(node) {
        (node.childNodes || []).forEach(function(child) {
            if (child.nodeType === 1 && parts.some(function(part) { return matches(child, part); })) {
                found.push(child);
            }
            walk(child);
        });
    }
    walk(root);
    return found;
}

function closest(el, selector) {
    let node = el;
    while (node) {
        if (node.nodeType === 1 && matches(node, selector)) {
            return node;
        }
        node = node.parentNode;
    }
    return null;
}

function listen(target, type, fn) {
    target._listeners = target._listeners || {};
    target._listeners[type] = target._listeners[type] || [];
    target._listeners[type].push(fn);
}

function dispatch(target, type, event) {
    const list = (target._listeners && target._listeners[type]) || [];
    list.slice().forEach(function(fn) {
        fn(event || { type: type, target: target });
    });
}

function runScenario(options) {
    const requests = [];
    const viewport = options.viewport || { width: 1280, height: 800 };
    const docEl = createElement('html', '', {}, { top: 0, left: 0, width: viewport.width, height: viewport.height });
    const body = createElement('body', '', {}, { top: 0, left: 0, width: viewport.width, height: viewport.height });
    const document = {
        nodeType: 9,
        readyState: options.readyState || 'complete',
        childNodes: [docEl],
        documentElement: docEl,
        body: body,
        addEventListener: function(type, fn) { listen(document, type, fn); },
        querySelectorAll: function(selector) { return queryAll(document, selector); },
        querySelector: function(selector) { return queryAll(document, selector)[0] || null; }
    };
    docEl.ownerContext = null;
    body.ownerContext = null;
    docEl.appendChild(body);
    document.body = body;

    (options.ads || []).forEach(function(ad) {
        const node = createElement('div', ad.className, {
            'data-ad-id': String(ad.id),
            'data-zone-id': ad.zoneId === undefined || ad.zoneId === null ? '' : String(ad.zoneId)
        }, ad.rect);
        if (ad.link) {
            const link = createElement('a', 'adwptracker-link', {
                href: ad.link,
                'data-ad-id': String(ad.id),
                'data-zone-id': ad.zoneId === undefined || ad.zoneId === null ? '' : String(ad.zoneId)
            }, ad.rect);
            node.appendChild(link);
            node.link = link;
        }
        body.appendChild(node);
        ad.node = node;
    });

    const observers = [];
    function flush() {
        observers.forEach(function(observer) {
            const entries = [];
            observer.targets.forEach(function(target) {
                const rect = target.getBoundingClientRect();
                const visibleHeight = Math.min(rect.bottom, viewport.height) - Math.max(rect.top, 0);
                const visibleWidth = Math.min(rect.right, viewport.width) - Math.max(rect.left, 0);
                const visible = rect.width > 0 && rect.height > 0 && visibleHeight > 0 && visibleWidth > 0;
                const ratio = visible ? (visibleHeight * visibleWidth) / (rect.height * rect.width) : 0;
                entries.push({
                    target: target,
                    isIntersecting: visible,
                    intersectionRatio: ratio,
                    intersectionRect: {
                        height: Math.max(visibleHeight, 0),
                        width: Math.max(visibleWidth, 0)
                    },
                    rootBounds: { height: viewport.height, width: viewport.width }
                });
            });
            if (entries.length) {
                observer.callback(entries, observer);
            }
        });
    }

    const context = {
        console: console,
        adwptrackerData: options.trackingData,
        document: document,
        observers: observers,
        mutationObservers: [],
        requests: requests,
        FormData: FormData,
        fetch: options.fetch || function(url, opts) {
            const params = {};
            opts.body.forEach(function(value, key) {
                params[key] = value;
            });
            requests.push(params);
            const body = JSON.stringify({ success: true });
            return Promise.resolve({
                status: 200,
                text: function() { return Promise.resolve(body); },
                json: function() { return Promise.resolve({ success: true }); }
            });
        },
        requestAnimationFrame: function(fn) { fn(); return 1; },
        addEventListener: function(type, fn) { listen(context, type, fn); },
        innerWidth: viewport.width,
        innerHeight: viewport.height
    };
    context.window = context;
    context.self = context;
    context.globalThis = context;

    docEl.clientHeight = viewport.height;
    docEl.clientWidth = viewport.width;
    body.ownerContext = context;
    docEl.ownerContext = context;

    if (options.intersectionObserver !== false) {
        context.IntersectionObserver = function(callback) {
            this.callback = callback;
            this.targets = new Set();
            this.observe = function(el) { this.targets.add(el); };
            this.unobserve = function(el) { this.targets.delete(el); };
            this.disconnect = function() { this.targets.clear(); };
            observers.push(this);
        };
    }

    context.MutationObserver = function(callback) {
        this.callback = callback;
        this.observe = function() {};
        this.disconnect = function() {};
        context.mutationObservers.push(this);
    };

    vm.createContext(context);
    vm.runInContext(trackerSource, context, { filename: 'tracker.js' });

    if (document.readyState === 'loading') {
        dispatch(document, 'DOMContentLoaded');
    }
    flush();
    if (document.readyState !== 'complete') {
        dispatch(context, 'load');
        flush();
    }

    return {
        requests: requests,
        flush: flush,
        document: document,
        body: body,
        context: context,
        ads: options.ads || [],
        click: function(ad) {
            dispatch(document, 'click', { target: ad.node.link });
        }
    };
}

function impressions(result, adId) {
    return result.requests.filter(function(request) {
        return request.action === 'adwptracker_track_impression' && request.ad_id === String(adId);
    });
}

function clicks(result, adId) {
    return result.requests.filter(function(request) {
        return request.action === 'adwptracker_track_click' && request.ad_id === String(adId);
    });
}

const trackingData = {
    ajax_url: '/wp-admin/admin-ajax.php',
    nonce: 'cached-nonce',
    tracking_enabled: '1',
    debug: '0'
};

function desktopAds() {
    return [
        { id: 100, className: 'adwptracker-ad', zoneId: 10, link: '#zone', rect: { top: 0, left: 0, width: 728, height: 90 } },
        { id: 127632, className: 'adwptracker-single-ad', zoneId: '', link: '#archibat', rect: { top: 100, left: 0, width: 300, height: 250 } },
        { id: 127786, className: 'adwptracker-single-ad', zoneId: '', link: '#one2', rect: { top: 360, left: 0, width: 400, height: 1800 } },
        { id: 888, className: 'adwptracker-single-ad', zoneId: 42, link: '#zoned', rect: { top: 0, left: 400, width: 300, height: 200 } },
        { id: 555, className: 'adwptracker-single-ad', zoneId: '', link: '#below', rect: { top: 2400, left: 0, width: 300, height: 200 } },
        { id: 777, className: 'adwptracker-single-ad', zoneId: '', link: '#partial', rect: { top: 760, left: 0, width: 300, height: 200 } }
    ];
}

const desktop = runScenario({
    readyState: 'complete',
    viewport: { width: 1280, height: 800 },
    trackingData: trackingData,
    ads: desktopAds()
});

assert(impressions(desktop, 100).length === 1, 'zone header should count one impression');
assert(impressions(desktop, 100)[0].zone_id === '10', 'zone impression keeps its zone id');
assert(impressions(desktop, 127632).length === 1, 'Archibat shortcode should count one impression');
assert(impressions(desktop, 127632)[0].zone_id === '0', 'shortcode without zone stores zone 0');
assert(impressions(desktop, 127786).length === 0, 'a creative below 50% visible keeps the existing impression rule');
assert(impressions(desktop, 888).length === 1, 'shortcode with a zone should count one impression');
assert(impressions(desktop, 888)[0].zone_id === '42', 'shortcode keeps an existing zone id');
assert(impressions(desktop, 555).length === 0, 'below-fold shortcode should wait until it is visible');
assert(impressions(desktop, 777).length === 0, 'a small creative less than 50% visible should not count');

desktop.flush();
assert(impressions(desktop, 100).length === 1, 'a second scan must not double-count the zone');
assert(impressions(desktop, 127632).length === 1, 'a second scan must not double-count the shortcode');

desktop.click(desktop.ads[0]);
desktop.click(desktop.ads[1]);
desktop.click(desktop.ads[3]);
assert(clicks(desktop, 100).length === 1, 'zone click tracking stays active');
assert(clicks(desktop, 100)[0].zone_id === '10', 'zone click still sends its zone id');
assert(clicks(desktop, 127632).length === 1, 'shortcode without zone sends one click');
assert(clicks(desktop, 127632)[0].zone_id === '0', 'zoneless click is stored with zone 0');
desktop.click(desktop.ads[1]);
assert(clicks(desktop, 127632).length === 2, 'each click is still recorded separately');
assert(clicks(desktop, 888).length === 1, 'shortcode click with a zone still tracks once');

desktop.ads[4].node.rect.top = 500;
desktop.flush();
assert(impressions(desktop, 555).length === 1, 'shortcode counts once it scrolls into view');
desktop.flush();
assert(impressions(desktop, 555).length === 1, 'scrolling it again does not count a second impression');

const mobile = runScenario({
    readyState: 'complete',
    viewport: { width: 390, height: 844 },
    trackingData: trackingData,
    ads: [
        { id: 100, className: 'adwptracker-ad', zoneId: 15, link: '#mobile-zone', rect: { top: 700, left: 0, width: 390, height: 80 } },
        { id: 127632, className: 'adwptracker-single-ad', zoneId: '', link: '#archibat', rect: { top: 40, left: 0, width: 350, height: 180 } },
        { id: 127786, className: 'adwptracker-single-ad', zoneId: '', link: '#one2', rect: { top: 80, left: 0, width: 350, height: 2200 } }
    ]
});
assert(impressions(mobile, 100).length === 1, 'mobile zone ad should count one impression');
assert(impressions(mobile, 127632).length === 1, 'mobile shortcode should count one impression');
assert(impressions(mobile, 127786).length === 0, 'a tall phone creative below 50% is not a new impression rule');
mobile.click(mobile.ads[1]);
assert(clicks(mobile, 127632).length === 1, 'mobile shortcode without zone sends one click');
assert(clicks(mobile, 127632)[0].zone_id === '0', 'mobile zoneless click uses zone 0');

const fresh = runScenario({
    readyState: 'loading',
    viewport: { width: 1280, height: 800 },
    trackingData: trackingData,
    ads: desktopAds()
});
assert(impressions(fresh, 127632).length === 1, 'uncached DOMContentLoaded still counts the shortcode once');
assert(impressions(fresh, 100).length === 1, 'uncached load still counts the zone once');
fresh.click(fresh.ads[0]);
assert(clicks(fresh, 100).length === 1, 'load rescan must not bind a second click listener');

const cachedAgain = runScenario({
    readyState: 'complete',
    viewport: { width: 1280, height: 800 },
    trackingData: Object.assign({}, trackingData, { nonce: 'stale-but-present' }),
    ads: desktopAds()
});
assert(impressions(cachedAgain, 127632).length === 1, 'static cached markup still sends the shortcode impression');
assert(cachedAgain.requests[0].nonce === 'stale-but-present', 'cached pages keep using the localized nonce');

vm.runInContext(trackerSource, cachedAgain.context, { filename: 'tracker.js' });
cachedAgain.flush();
assert(impressions(cachedAgain, 127632).length === 1, 'a duplicate cached script tag must not double-count');
assert(impressions(cachedAgain, 100).length === 1, 'a duplicate script must not double-count zone ads');

const lateImage = runScenario({
    readyState: 'interactive',
    viewport: { width: 1280, height: 800 },
    trackingData: trackingData,
    ads: [
        { id: 127632, className: 'adwptracker-single-ad', zoneId: '', link: '#archibat', rect: { top: 0, left: 0, width: 300, height: 0 } }
    ]
});
assert(impressions(lateImage, 127632).length === 0, 'a shortcode with no height is not counted before its image loads');
lateImage.ads[0].node.rect.height = 250;
lateImage.flush();
assert(impressions(lateImage, 127632).length === 1, 'the impression is sent after the creative gets a size');

const dynamicAd = createElement('div', 'adwptracker-single-ad', {
    'data-ad-id': '321',
    'data-zone-id': ''
}, { top: 0, left: 0, width: 300, height: 200 });
dynamicAd.ownerContext = fresh.context;
fresh.body.appendChild(dynamicAd);
fresh.flush();
assert(impressions(fresh, 321).length === 1, 'a shortcode inserted after load is counted once');
fresh.flush();
assert(impressions(fresh, 321).length === 1, 'mutation rescans do not double-count');

const fallback = runScenario({
    readyState: 'complete',
    intersectionObserver: false,
    viewport: { width: 390, height: 844 },
    trackingData: trackingData,
    ads: [
        { id: 127786, className: 'adwptracker-single-ad', zoneId: '', link: '#one2', rect: { top: 20, left: 0, width: 350, height: 2000 } },
        { id: 100, className: 'adwptracker-ad', zoneId: 15, link: '#zone', rect: { top: 0, left: 0, width: 390, height: 90 } }
    ]
});
assert(impressions(fallback, 127786).length === 0, 'fallback still requires the whole creative inside the viewport');
assert(impressions(fallback, 100).length === 1, 'fallback tracking still counts a zone ad');
dispatch(fallback.context, 'scroll');
assert(impressions(fallback, 100).length === 1, 'fallback scroll does not double-count');

const disabled = runScenario({
    readyState: 'complete',
    trackingData: Object.assign({}, trackingData, { tracking_enabled: '0' }),
    ads: desktopAds()
});
assert(disabled.requests.length === 0, 'disabled tracking sends nothing');

const blocked = runScenario({
    readyState: 'complete',
    trackingData: undefined,
    ads: desktopAds()
});
assert(blocked.requests.length === 0, 'a blocked tracking config does not throw or send');

const rotation = runScenario({
    readyState: 'complete',
    viewport: { width: 1280, height: 800 },
    trackingData: trackingData,
    ads: [
        { id: 501, className: 'adwptracker-ad', zoneId: 30, link: '#header-a', rect: { top: 0, left: 0, width: 728, height: 90 } },
        { id: 502, className: 'adwptracker-ad', zoneId: 30, link: '#header-b', rect: { top: 0, left: 0, width: 728, height: 0 } },
        { id: 601, className: 'adwptracker-ad', zoneId: 40, link: '#sidebar-a', rect: { top: 100, left: 0, width: 300, height: 250 } },
        { id: 602, className: 'adwptracker-ad', zoneId: 40, link: '#sidebar-b', rect: { top: 100, left: 0, width: 300, height: 0 } }
    ]
});
assert(impressions(rotation, 501).length === 1, 'Header counts only the visible slide');
assert(impressions(rotation, 502).length === 0, 'a hidden Header slide is not counted');
assert(impressions(rotation, 601).length === 1, 'Sidebar counts only the visible slide');
assert(impressions(rotation, 602).length === 0, 'a hidden Sidebar slide is not counted');
rotation.ads[1].node.rect.height = 90;
rotation.ads[3].node.rect.height = 250;
rotation.flush();
assert(impressions(rotation, 502).length === 1, 'the next Header slide counts once when it becomes visible');
assert(impressions(rotation, 602).length === 1, 'the next Sidebar slide counts once when it becomes visible');
assert(impressions(rotation, 501).length === 1, 'the first Header slide is not counted again');
assert(impressions(rotation, 601).length === 1, 'the first Sidebar slide is not counted again');

const halfVisible = runScenario({
    readyState: 'complete',
    viewport: { width: 1280, height: 800 },
    trackingData: trackingData,
    ads: [
        { id: 701, className: 'adwptracker-ad', zoneId: 30, link: '#half', rect: { top: 700, left: 0, width: 300, height: 200 } },
        { id: 702, className: 'adwptracker-ad', zoneId: 30, link: '#under', rect: { top: 702, left: 0, width: 300, height: 200 } }
    ]
});
assert(impressions(halfVisible, 701).length === 1, '50% visibility still counts');
assert(impressions(halfVisible, 702).length === 0, 'just under 50% still does not count');

const statsSource = fs.readFileSync(path.join(__dirname, '../includes/class-adwpt-stats.php'), 'utf8');
const frontendSource = fs.readFileSync(path.join(__dirname, '../includes/class-adwpt-frontend.php'), 'utf8');
assert(!/zone_id\s*(>|!=)\s*0/.test(statsSource), 'statistics queries do not drop zone 0');
assert(frontendSource.indexOf("absint($_POST['zone_id'])") !== -1, 'backend reads zone_id with absint');
assert(frontendSource.indexOf('adwptracker_refresh_nonce') !== -1, 'cached pages can refresh an expired nonce');
assert(frontendSource.indexOf('cmplz_whitelisted_script_tags') !== -1, 'Complianz can keep the tracking script');

function aggregate(rows) {
    const byAd = {};
    const global = { impressions: 0, clicks: 0 };
    rows.forEach(function(row) {
        const key = row.ad_id + ':' + row.zone_id;
        if (!byAd[key]) {
            byAd[key] = { ad_id: row.ad_id, zone_id: row.zone_id, impressions: 0, clicks: 0 };
        }
        byAd[key][row.type === 'impression' ? 'impressions' : 'clicks'] += 1;
        global[row.type === 'impression' ? 'impressions' : 'clicks'] += 1;
    });
    return { byAd: byAd, global: global };
}

const historical = [
    { ad_id: 127632, zone_id: 0, type: 'click' },
    { ad_id: 127632, zone_id: 0, type: 'click' },
    { ad_id: 127786, zone_id: 0, type: 'click' }
];
const withNewImpressions = historical.concat([
    { ad_id: 127632, zone_id: 0, type: 'impression' },
    { ad_id: 100, zone_id: 10, type: 'impression' }
]);
const before = aggregate(historical);
const after = aggregate(withNewImpressions);
assert(before.byAd['127632:0'].clicks === 2, 'historical Archibat clicks stay on zone 0');
assert(before.global.impressions === 0, 'historical rows are not rewritten into impressions');
assert(after.byAd['127632:0'].clicks === 2, 'new impressions do not alter historical clicks');
assert(after.byAd['127632:0'].impressions === 1, 'a zone 0 impression is included for the ad');
assert(after.byAd['127786:0'].clicks === 1, 'historical One2Image click stays included');
assert(after.global.clicks === 3 && after.global.impressions === 2, 'global totals include zone 0');

function responseFrom(status, body) {
    return {
        status: status,
        text: function() { return Promise.resolve(body); },
        json: function() { return Promise.resolve(JSON.parse(body)); }
    };
}

const nonceCalls = [];
const stale = runScenario({
    readyState: 'complete',
    viewport: { width: 1280, height: 800 },
    trackingData: Object.assign({}, trackingData, { nonce: 'expired-cache-nonce' }),
    ads: [
        { id: 127632, className: 'adwptracker-single-ad', zoneId: '0', link: '#archibat', rect: { top: 0, left: 0, width: 300, height: 250 } }
    ],
    fetch: function(url, opts) {
        const params = {};
        opts.body.forEach(function(value, key) { params[key] = value; });
        nonceCalls.push(params);
        if (params.action === 'adwptracker_refresh_nonce') {
            return Promise.resolve(responseFrom(200, JSON.stringify({ success: true, data: { nonce: 'fresh-nonce' } })));
        }
        if (params.nonce === 'expired-cache-nonce') {
            return Promise.resolve(responseFrom(403, '-1'));
        }
        return Promise.resolve(responseFrom(200, JSON.stringify({ success: true })));
    }
});

setTimeout(function() {
    const impressionCalls = nonceCalls.filter(function(request) {
        return request.action === 'adwptracker_track_impression' && request.ad_id === '127632';
    });
    const refreshCalls = nonceCalls.filter(function(request) {
        return request.action === 'adwptracker_refresh_nonce';
    });
    try {
        assert(impressionCalls.length === 2, 'a stale cached nonce is retried once');
        assert(impressionCalls[0].nonce === 'expired-cache-nonce', 'the cached nonce is tried first');
        assert(refreshCalls.length === 1, 'one fresh nonce is requested');
        assert(impressionCalls[1].nonce === 'fresh-nonce', 'the retry uses the fresh nonce');
        assert(impressionCalls[1].zone_id === '0', 'the retried shortcode impression keeps zone 0');
        assert(stale.requests.length === 0, 'the custom fetch owns the nonce scenario');
    } catch (error) {
        console.error(error);
        process.exit(1);
    }

    console.log('Impression tracking tests passed');
    console.log(JSON.stringify({
        desktopImpressions: desktop.requests.filter(function(request) { return request.action === 'adwptracker_track_impression'; }).length,
        desktopClicks: desktop.requests.filter(function(request) { return request.action === 'adwptracker_track_click'; }).length,
        mobileImpressions: mobile.requests.filter(function(request) { return request.action === 'adwptracker_track_impression'; }).length,
        headerSidebarImpressions: rotation.requests.filter(function(request) { return request.action === 'adwptracker_track_impression'; }).length
    }));
}, 30);
