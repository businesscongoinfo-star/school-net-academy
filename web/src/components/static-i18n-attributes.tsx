import { useEffect } from 'react';
import { useLanguage, translate } from '../lib/language';

const attributes = ['placeholder', 'title', 'alt', 'aria-label', 'aria-description'] as const;
const marker = (attribute: string) => `data-sna-i18n-${attribute}`;
const selector = attributes.map((attribute) => `[${marker(attribute)}]`).join(',');

/**
 * Localizes compile-time string attributes (labels, placeholders and
 * accessible names) without changing values entered by a school or a user.
 * JSX literals carry a data-sna-i18n-* source marker; dynamic values do not.
 */
export function StaticI18nAttributes() {
  const language = useLanguage();

  useEffect(() => {
    const root = document.documentElement;
    root.lang = language;
    root.dir = language === 'ar' ? 'rtl' : 'ltr';

    const localize = (element: Element) => {
      for (const attribute of attributes) {
        const source = element.getAttribute(marker(attribute));
        if (source === null) continue;
        const translated = translate(language, source);
        if (element.getAttribute(attribute) !== translated) {
          element.setAttribute(attribute, translated);
        }
      }
    };

    const localizeTree = (node: Node) => {
      if (node instanceof Element) {
        if (node.matches(selector)) localize(node);
        node.querySelectorAll(selector).forEach(localize);
      }
    };

    localizeTree(document.documentElement);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'childList') {
          record.addedNodes.forEach(localizeTree);
        } else if (record.type === 'attributes' && record.target instanceof Element) {
          localize(record.target);
        }
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [...attributes, ...attributes.map(marker)],
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [language]);

  return null;
}
