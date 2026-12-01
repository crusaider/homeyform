// True when it is dark outside: after 17:00 or before 07:00.
// The Lounge's motion light asks this before it switches on.
const hour = new Date().getHours();
return hour >= 17 || hour < 7;
