/* Site Actions: authors decide what a visitor's AI assistant may do on the site. */
export const FILE = '/agent-actions.json';
export const TYPES = {
  open: { name: 'Open a page', hint: 'Address, such as /pricing', params: [] },
  read: { name: 'Read a page', hint: 'Address of the page to read', params: [] },
  search: { name: 'Search pages', hint: 'Index file, such as /query-index.json', params: ['query'] },
  fill: { name: 'Fill in a form', hint: 'Address of the page with the form', params: [] },
};

export async function loadActions(client) {
  const sheet = await client.getJson(FILE);
  return Array.isArray(sheet?.data) ? sheet.data : [];
}

export const saveActions = (client, data) => client.putJson(FILE, { ':type': 'sheet', total: data.length, limit: data.length, offset: 0, data });

const NAME = /^[a-z][a-z0-9_-]{2,59}$/;

/** Problems an author must solve before the action can go to visitors. */
export function validate(action, others, pageExists) {
  const out = [];
  if (!NAME.test(action.name)) out.push('Name: 3 to 60 characters, small letters, digits, - or _');
  if (others.some((o) => o !== action && o.name === action.name)) out.push('Another action has this name');
  if ((action.description || '').length < 20) out.push('Description: say in a sentence when to use it (20 characters or more)');
  if (!TYPES[action.type]) out.push('Choose what it does');
  if (!action.target?.startsWith('/')) out.push('Target must be an address on this site, starting with /');
  else if (action.type !== 'search' && !pageExists(action.target)) out.push(`${action.target} does not exist`);
  if (action.type === 'fill' && !action.fields?.trim()) out.push('List the form fields the assistant may fill in');
  if (/passw|card|iban|cvv|ssn/i.test(action.fields || '')) out.push('Passwords and payment data must not be filled in by an assistant');
  return out;
}

/** Pages with a clear task, as starting points. */
export function suggestActions(site) {
  const pick = (path, name, description, type = 'open', fields = '') => (site.byPath.has(path) ? [{ name, description, type, target: path, fields, active: 'no' }] : []);
  return [
    ...pick('/pricing', 'read_pricing', 'Read the current plans and prices. Use it when the visitor asks what the product costs.', 'read'),
    ...pick('/demo', 'request_demo', 'Prepare the demo request form with the details the visitor gave. The visitor checks and sends it.', 'fill', 'first name, last name, work email, company'),
    ...pick('/register', 'start_trial', 'Open the free trial sign-up. Use it when the visitor wants to try the product.'),
    ...pick('/contact', 'contact_sales', 'Open the contact page. Use it when the visitor wants to talk to a person.'),
    ...pick('/customer', 'find_customer_story', 'Read the list of customer stories. Use it when the visitor asks who uses the product.', 'read'),
  ];
}
