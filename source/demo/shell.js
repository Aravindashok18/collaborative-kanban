// Starts the API once, then opens the app twice, signed in as two different people.
const PEOPLE = [
  ['priya@abc.example', 'Priya Reddy, branch admin, Hyderabad'],
  ['arjun@abc.example', 'Arjun Mehta, member, Hyderabad'],
  ['rahul@abc.example', 'Rahul Sharma, organization admin'],
  ['sneha@abc.example', 'Sneha Iyer, branch admin, Bangalore'],
  ['kiran@xyz.example', 'Kiran Patil, member in two companies'],
  ['meera@xyz.example', 'Meera Nair, organization admin, XYZ Solutions'],
];
const status = document.getElementById('status');
const main = document.querySelector('main');
const dialog = document.querySelector('dialog');
document.getElementById('about').onclick = () => dialog.showModal();
document.getElementById('close').onclick = () => dialog.close();

function pane(index) {
  const section = document.createElement('section');
  const label = document.createElement('label');
  const select = document.createElement('select');
  for (const [email, text] of PEOPLE) select.add(new Option(text, email));
  select.selectedIndex = index;
  label.append('Signed in as', select);
  const frame = document.createElement('iframe');
  const open = () => {
    frame.title = `Kanban app, signed in as ${select.selectedOptions[0].text}`;
    frame.src = `./client.html?user=${encodeURIComponent(select.value)}`;
  };
  select.onchange = open;
  open();
  section.append(label, frame);
  if (index) section.classList.add('off');
  return section;
}

try {
  const { startDemoServer } = await import(/* @vite-ignore */ new URL('./server/api.js', document.baseURI).href);
  window.kanbanServer = await startDemoServer((text) => { status.textContent = text; });
  const panes = [pane(0), pane(1)];
  main.replaceChildren(...panes);
  const tabs = document.querySelectorAll('nav button');
  tabs.forEach((tab, i) => {
    tab.onclick = () => {
      tabs.forEach((t, j) => t.setAttribute('aria-pressed', String(i === j)));
      panes.forEach((p, j) => p.classList.toggle('off', i !== j));
    };
  });
} catch (err) {
  console.error(err);
  status.textContent = 'The demo could not start in this browser. Try a current version of Chrome, Edge, Firefox or Safari, or see the code on GitHub.';
}
