const output = document.getElementById("timelineOutput");
window.mse.read_timeline().then((timeline) => {
  output.textContent = JSON.stringify(timeline, null, 2);
}).catch((error) => {
  output.textContent = "Could not read timeline: " + error.message;
});
