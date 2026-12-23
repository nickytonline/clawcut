export function isElement(target: EventTarget | null): target is Element {
  return !!target && "nodeType" in target && target.nodeType === Node.ELEMENT_NODE;
}
