const reply = document.querySelector('#reply');
const lunch = document.querySelector('#lunch');
const bars = [...document.querySelectorAll('progress')];
const meals = { morning: [106, 70, 24], bowl: [68, 38, 24] };
let logged = false;

function remaining() {
  return bars.map(bar => bar.max - bar.value);
}

lunch.addEventListener('click', () => {
  logged = !logged;
  lunch.textContent = logged ? 'Remove the bowl from lunch.' : 'Log my salmon bowl for lunch.';
  bars.forEach((bar, i) => {
    bar.value = meals.morning[i] + (logged ? meals.bowl[i] : 0);
    bar.closest('label').querySelector('b').textContent = bar.value;
  });
  document.querySelector('#kcal').textContent = logged ? '1,560' : '920';
  reply.textContent = logged
    ? 'Logged your salmon rice bowl for lunch. That adds 640 kcal and 38 g of protein.'
    : 'Removed the bowl from lunch. You’re back to 920 kcal for the day.';
});

document.querySelector('#protein').addEventListener('click', () => {
  reply.textContent = `You have ${remaining()[1]} g of protein left to reach your daily target of 156 g.`;
});

document.querySelector('#dinner').addEventListener('click', () => {
  const [carbs, protein, fat] = remaining();
  reply.textContent = `You have ${logged ? '540' : '1,180'} kcal left for dinner. That’s ${carbs} g of carbs, ${protein} g of protein and ${fat} g of fat.`;
});

const copy = document.querySelector('#copy');
const command = document.querySelector('#command');
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(command.textContent);
    copy.textContent = 'Copied';
  } catch {
    window.getSelection().selectAllChildren(command);
    copy.textContent = 'Selected';
  }
  setTimeout(() => { copy.textContent = 'Copy'; }, 2500);
});
