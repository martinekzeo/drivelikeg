// STUB – replaced by agent D
export class UI {
  constructor(root, { cars }) {
    this.root = root; this.cars = cars;
    this.onStart = () => {}; this.onResume = () => {}; this.onRestart = () => {}; this.onQuit = () => {}; this.onSettings = () => {}; this.onPreviewCar = () => {};
    this.btn = document.createElement('button'); this.btn.textContent = 'JEDEM'; this.btn.style.cssText = 'position:fixed;bottom:40px;left:50%;pointer-events:auto;font-size:24px';
    this.btn.onclick = () => this.onStart({ carId: cars[0].id, paint: cars[0].paints[0], timeOfDay: 'day' });
    root.appendChild(this.btn);
  }
  showMenu() { this.btn.style.display = ''; } showPause() {} hidePause() {} showHud() { this.btn.style.display = 'none'; } hideAll() {}
  updateHud() {} setMinimap() {} toast(t) { console.log(t); }
}
