/*******************************************************************************

    uBlock Origin Lite - a comprehensive, MV3-compliant content blocker
    Copyright (C) 2022-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock
*/

// Right-click (context) menu entries:
// - "Create a custom filter": opens the element picker in the current tab.
// - "Remove all custom filters for this site": deletes the custom filters
//   which apply to the current site, and removes their effect from the page
//   without reloading the tab.

import {
    customFiltersFromHostname,
    removeCustomFilters,
    startCustomFilters,
} from './filter-manager.js';

import { browser, i18n } from './ext.js';
import { registerContentScripts } from './scripting-manager.js';
import { ubolLog } from './debug.js';

/******************************************************************************/

const MENU_CREATE_FILTER = 'ubol-create-custom-filter';
const MENU_REMOVE_SITE_FILTERS = 'ubol-remove-site-custom-filters';

const MENU_CONTEXTS = [
    'page',
    'frame',
    'selection',
    'link',
    'editable',
    'image',
    'video',
    'audio',
];

const MENU_DOCUMENT_PATTERNS = [ 'http://*/*', 'https://*/*' ];

/******************************************************************************/

export async function createContextMenus() {
    const menus = browser.contextMenus;
    if ( menus === undefined ) { return; }
    try {
        await menus.removeAll();
        const common = {
            contexts: MENU_CONTEXTS,
            documentUrlPatterns: MENU_DOCUMENT_PATTERNS,
        };
        menus.create({
            id: MENU_CREATE_FILTER,
            title: i18n.getMessage('pickerTipEnter') || 'Create a custom filter',
            ...common,
        });
        menus.create({
            id: MENU_REMOVE_SITE_FILTERS,
            title: i18n.getMessage('contextMenuRemoveSiteFilters') ||
                'Remove all custom filters for this site',
            ...common,
        });
    } catch (reason) {
        ubolLog(`createContextMenus/${reason}`);
    }
}

/******************************************************************************/

export function onContextMenuClicked(info, tab) {
    const tabId = tab?.id;
    if ( typeof tabId !== 'number' || tabId < 0 ) { return; }
    switch ( info.menuItemId ) {
    case MENU_CREATE_FILTER:
        return openPicker(tabId);
    case MENU_REMOVE_SITE_FILTERS:
        return removeSiteCustomFilters(tabId, info.pageUrl || tab.url);
    default:
        break;
    }
}

/******************************************************************************/

// Same as the popup's "Create a custom filter" button.

function openPicker(tabId) {
    if ( browser.scripting === undefined ) { return; }
    return browser.scripting.executeScript({
        files: [
            '/js/scripting/css-procedural-api.js',
            '/js/scripting/tool-overlay.js',
            '/js/scripting/picker.js',
        ],
        target: { tabId },
    }).catch(reason => {
        ubolLog(`openPicker/${reason}`);
    });
}

/******************************************************************************/

// Removes all the custom filters which apply to the page's hostname, i.e.
// those stored for the hostname itself and for its parent domains (the same
// set the "Remove a custom filter" tool lists).

async function removeSiteCustomFilters(tabId, pageURL) {
    let hostname = '';
    try {
        const url = new URL(pageURL);
        if ( /^https?:$/.test(url.protocol) ) {
            hostname = url.hostname;
        }
    } catch {
    }
    if ( hostname === '' ) { return; }

    const selectors = await customFiltersFromHostname(hostname);
    if ( selectors.length === 0 ) { return; }

    const modified = await removeCustomFilters(hostname, selectors);
    if ( modified !== true ) { return; }

    // Future page loads
    await registerContentScripts();

    // Current page, without reloading
    await refreshCustomFiltersInTab(tabId);
}

/******************************************************************************/

// For every frame where custom filters are currently enforced: undo them,
// then enforce again whatever custom filters still apply to that frame.

async function refreshCustomFiltersInTab(tabId) {
    if ( browser.scripting === undefined ) { return; }

    const results = await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: ( ) => {
            const details = self.customFilters;
            if ( details instanceof Object === false ) { return null; }
            if ( self.customProceduralFiltererAPI instanceof Object ) {
                self.customProceduralFiltererAPI.reset();
            }
            self.customFilters = undefined;
            return { plainSelectors: details.plainSelectors || [] };
        },
    }).catch(reason => {
        ubolLog(`refreshCustomFiltersInTab/${reason}`);
    });
    if ( Array.isArray(results) === false ) { return; }

    const promises = [];
    for ( const { frameId, result } of results ) {
        if ( result instanceof Object === false ) { continue; }
        promises.push(refreshCustomFiltersInFrame(tabId, frameId, result));
    }
    await Promise.all(promises);
}

async function refreshCustomFiltersInFrame(tabId, frameId, details) {
    const { plainSelectors } = details;
    if ( plainSelectors.length !== 0 ) {
        // Must match exactly the CSS inserted by injectCustomFilters()
        await browser.scripting.removeCSS({
            css: `${plainSelectors.join(',\n')}{display:none!important;}`,
            origin: 'USER',
            target: { tabId, frameIds: [ frameId ] },
        }).catch(reason => {
            ubolLog(`refreshCustomFiltersInFrame/removeCSS/${reason}`);
        });
    }
    await startCustomFilters(tabId, frameId);
}

/******************************************************************************/
