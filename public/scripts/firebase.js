import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  linkWithCredential,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  deleteToken,
  getMessaging,
  getToken,
  isSupported,
  onMessage
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
const firebaseConfig = {
  apiKey: "AIzaSyCDD1t1YWOvlrORayxwA-m9wdJSZyE4HGs",
  authDomain: "configurador-rol.firebaseapp.com",
  projectId: "configurador-rol",
  messagingSenderId: "655993696182",
  appId: "1:655993696182:web:2568ea7fc7b421543ddb17",
  measurementId: "G-NS46XJF6SN"
};

export const googleCalendarOAuthClientId = "655993696182-509f2c9gn01ndjrlghkpkgt81984feaq.apps.googleusercontent.com";
export const firebaseVapidKey = "BM1GZX4g8BVegT-zSr4-VnH8m2dkr700heKeEgGxM8xENwCL1YYzj4rHCKK9SP3vmEh4WdSG0M2IsnqQNkrYVBM";

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const provider = new GoogleAuthProvider();

export {
  EmailAuthProvider,
  GoogleAuthProvider,
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  createUserWithEmailAndPassword,
  deleteDoc,
  deleteToken,
  doc,
  getDoc,
  getDocs,
  increment,
  getMessaging,
  limit,
  linkWithCredential,
  onAuthStateChanged,
  onSnapshot,
  orderBy,
  query,
  getToken,
  isSupported,
  onMessage,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  runTransaction,
  sendPasswordResetEmail,
  serverTimestamp,
  setDoc,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  updateProfile,
  updateDoc,
  where,
  writeBatch
};
