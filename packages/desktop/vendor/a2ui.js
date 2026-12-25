// Browser and Node use the same APIs. esbuild selects Lit's browser or SSR entry point.
export {Catalog, MessageProcessor, STRICT_VALIDATION} from '@a2ui/web_core'
export {basicCatalog, setMarkdownRenderer} from '@a2ui/web_core/catalogs/basic/v1'
export {A2uiLitElement, A2uiSurface} from '@a2ui/lit'
export {html, nothing} from 'lit'
export {default as definition} from '../hive-catalog.json' with {type:'json'}
