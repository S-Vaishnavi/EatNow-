/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import { 
  collection, 
  onSnapshot, 
  addDoc, 
  query, 
  where, 
  getDocs, 
  setDoc, 
  doc, 
  serverTimestamp,
  getDocFromServer
} from 'firebase/firestore';
import { 
  signInWithPopup, 
  GoogleAuthProvider, 
  onAuthStateChanged, 
  signOut,
  User as FirebaseUser
} from 'firebase/auth';
import { auth, db, OperationType, handleFirestoreError } from './firebase';
import { GoogleGenAI, Type } from "@google/genai";
import { 
  ShoppingBag, 
  Search, 
  Star, 
  Clock, 
  ChevronRight, 
  Plus, 
  Minus, 
  X, 
  User as UserIcon,
  LogOut,
  Sparkles,
  Utensils,
  ArrowLeft
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Toaster, toast } from 'sonner';

// --- Types ---
interface Restaurant {
  id: string;
  name: string;
  description: string;
  cuisine: string;
  rating: number;
  image: string;
  deliveryTime: string;
  isFeatured?: boolean;
}

interface MenuItem {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  price: number;
  image: string;
  category: string;
  isVeg: boolean;
}

interface CartItem extends MenuItem {
  quantity: number;
}

interface Order {
  id?: string;
  userId: string;
  restaurantId: string;
  items: { itemId: string; name: string; quantity: number; price: number }[];
  totalAmount: number;
  status: string;
  createdAt: any;
}

// --- Components ---

const ErrorBoundary = ({ children }: { children: React.ReactNode }) => {
  const [hasError, setHasError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      if (event.error?.message?.includes('Firestore Error')) {
        setHasError(true);
        setErrorMessage(event.error.message);
      }
    };
    window.addEventListener('error', handleError);
    return () => window.removeEventListener('error', handleError);
  }, []);

  if (hasError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-red-50 p-4">
        <div className="max-w-md w-full bg-white p-8 rounded-2xl shadow-xl border border-red-100">
          <h2 className="text-2xl font-bold text-red-600 mb-4">Something went wrong</h2>
          <p className="text-gray-600 mb-6">We encountered a technical issue. Please try refreshing the page.</p>
          <pre className="text-xs bg-gray-100 p-4 rounded overflow-auto max-h-40 mb-6">{errorMessage}</pre>
          <button 
            onClick={() => window.location.reload()}
            className="w-full py-3 bg-red-600 text-white rounded-xl font-semibold hover:bg-red-700 transition-colors"
          >
            Refresh Page
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

export default function App() {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [selectedRestaurant, setSelectedRestaurant] = useState<Restaurant | null>(null);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [aiRecommendation, setAiRecommendation] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [isAuthReady, setIsAuthReady] = useState(false);

  // --- Firebase Auth ---
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setIsAuthReady(true);
      if (u) {
        // Sync user to Firestore
        const userRef = doc(db, 'users', u.uid);
        setDoc(userRef, {
          uid: u.uid,
          displayName: u.displayName,
          email: u.email,
          photoURL: u.photoURL,
          role: 'user',
          createdAt: serverTimestamp()
        }, { merge: true }).catch(err => console.error("User sync error:", err));
      }
    });
    return () => unsubscribe();
  }, []);

  const login = async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
      toast.success('Logged in successfully!');
    } catch (error) {
      console.error('Login error:', error);
      toast.error('Failed to login');
    }
  };

  const logout = async () => {
    try {
      await signOut(auth);
      toast.success('Logged out successfully!');
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  // --- Data Fetching ---
  useEffect(() => {
    const q = query(collection(db, 'restaurants'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Restaurant));
      setRestaurants(data);
      
      // Seed data if empty
      if (data.length === 0 && isAuthReady) {
        seedDatabase();
      }
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'restaurants'));
    return () => unsubscribe();
  }, [isAuthReady]);

  useEffect(() => {
    if (!selectedRestaurant) {
      setMenuItems([]);
      return;
    }
    const q = query(collection(db, `restaurants/${selectedRestaurant.id}/menuItems`));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as MenuItem));
      setMenuItems(data);
    }, (error) => handleFirestoreError(error, OperationType.LIST, `restaurants/${selectedRestaurant.id}/menuItems`));
    return () => unsubscribe();
  }, [selectedRestaurant]);

  // --- AI Recommendations ---
  const getAiRecommendation = async () => {
    if (!selectedRestaurant || menuItems.length === 0) return;
    
    setIsAiLoading(true);
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
      const prompt = `You are a food expert for the restaurant "${selectedRestaurant.name}" which serves ${selectedRestaurant.cuisine}. 
      Based on the following menu items, recommend one "Must Try" dish and explain why in 2 short sentences.
      Menu: ${menuItems.map(m => `${m.name} (${m.description})`).join(', ')}`;

      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: prompt,
      });

      setAiRecommendation(response.text || "Try our chef's special today!");
    } catch (error) {
      console.error('AI error:', error);
      setAiRecommendation("Our signature dishes are highly recommended!");
    } finally {
      setIsAiLoading(false);
    }
  };

  useEffect(() => {
    if (selectedRestaurant && menuItems.length > 0) {
      getAiRecommendation();
    } else {
      setAiRecommendation(null);
    }
  }, [selectedRestaurant, menuItems.length]);

  // --- Cart Logic ---
  const addToCart = (item: MenuItem) => {
    setCart(prev => {
      const existing = prev.find(i => i.id === item.id);
      if (existing) {
        return prev.map(i => i.id === item.id ? { ...i, quantity: i.quantity + 1 } : i);
      }
      return [...prev, { ...item, quantity: 1 }];
    });
    toast.success(`Added ${item.name} to cart`);
  };

  const removeFromCart = (itemId: string) => {
    setCart(prev => {
      const existing = prev.find(i => i.id === itemId);
      if (existing && existing.quantity > 1) {
        return prev.map(i => i.id === itemId ? { ...i, quantity: i.quantity - 1 } : i);
      }
      return prev.filter(i => i.id !== itemId);
    });
  };

  const cartTotal = useMemo(() => cart.reduce((sum, item) => sum + (item.price * item.quantity), 0), [cart]);

  const placeOrder = async () => {
    if (!user) {
      login();
      return;
    }
    if (cart.length === 0) return;

    try {
      const order: Order = {
        userId: user.uid,
        restaurantId: selectedRestaurant?.id || '',
        items: cart.map(i => ({ itemId: i.id, name: i.name, quantity: i.quantity, price: i.price })),
        totalAmount: cartTotal,
        status: 'pending',
        createdAt: serverTimestamp()
      };

      await addDoc(collection(db, 'orders'), order);
      setCart([]);
      setIsCartOpen(false);
      toast.success('Order placed successfully! Tracking your meal...');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'orders');
    }
  };

  // --- Seed Data ---
  const seedDatabase = async () => {
    const restaurantsSeed = [
      {
        name: "The Gourmet Hub",
        description: "Exquisite fine dining with a modern twist.",
        cuisine: "Continental",
        rating: 4.8,
        image: "https://picsum.photos/seed/gourmet/800/600",
        deliveryTime: "30-40 mins",
        isFeatured: true
      },
      {
        name: "Spice Route",
        description: "Authentic Indian flavors from across the country.",
        cuisine: "Indian",
        rating: 4.5,
        image: "https://picsum.photos/seed/spice/800/600",
        deliveryTime: "25-35 mins"
      },
      {
        name: "Sushi Zen",
        description: "Fresh and artistic Japanese cuisine.",
        cuisine: "Japanese",
        rating: 4.7,
        image: "https://picsum.photos/seed/sushi/800/600",
        deliveryTime: "40-50 mins"
      }
    ];

    for (const res of restaurantsSeed) {
      const resRef = await addDoc(collection(db, 'restaurants'), res);
      const menuSeed = [
        {
          restaurantId: resRef.id,
          name: `${res.cuisine} Special`,
          description: "Chef's signature dish made with fresh ingredients.",
          price: 499,
          image: "https://picsum.photos/seed/dish1/400/300",
          category: "Main Course",
          isVeg: true
        },
        {
          restaurantId: resRef.id,
          name: "Classic Appetizer",
          description: "A perfect start to your meal.",
          price: 249,
          image: "https://picsum.photos/seed/dish2/400/300",
          category: "Starters",
          isVeg: false
        }
      ];
      for (const item of menuSeed) {
        await addDoc(collection(db, `restaurants/${resRef.id}/menuItems`), item);
      }
    }
  };

  // --- Render Helpers ---
  const filteredRestaurants = restaurants.filter(r => 
    r.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    r.cuisine.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#F5F5F5] font-sans text-[#1A1A1A]">
        <Toaster position="top-center" richColors />
        
        {/* Header */}
        <header className="sticky top-0 z-40 bg-white border-b border-gray-100 px-4 md:px-8 py-4 flex items-center justify-between shadow-sm">
          <div 
            className="flex items-center gap-2 cursor-pointer"
            onClick={() => setSelectedRestaurant(null)}
          >
            <div className="bg-[#FF6321] p-2 rounded-xl">
              <Utensils className="text-white w-6 h-6" />
            </div>
            <h1 className="text-2xl font-black tracking-tighter text-[#FF6321]">EATNOW</h1>
          </div>

          <div className="hidden md:flex flex-1 max-w-xl mx-8 relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 w-5 h-5" />
            <input 
              type="text" 
              placeholder="Search for restaurants or cuisines..."
              className="w-full bg-gray-50 border-none rounded-2xl py-3 pl-12 pr-4 focus:ring-2 focus:ring-[#FF6321] transition-all"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="flex items-center gap-4">
            {user ? (
              <div className="flex items-center gap-3">
                <img src={user.photoURL || ''} className="w-10 h-10 rounded-full border-2 border-[#FF6321]" referrerPolicy="no-referrer" />
                <button onClick={logout} className="p-2 text-gray-500 hover:text-red-500 transition-colors">
                  <LogOut className="w-6 h-6" />
                </button>
              </div>
            ) : (
              <button 
                onClick={login}
                className="flex items-center gap-2 bg-[#1A1A1A] text-white px-6 py-2.5 rounded-xl font-semibold hover:bg-gray-800 transition-all"
              >
                <UserIcon className="w-5 h-5" />
                Login
              </button>
            )}
            
            <button 
              onClick={() => setIsCartOpen(true)}
              className="relative p-2.5 bg-gray-100 rounded-xl hover:bg-gray-200 transition-all"
            >
              <ShoppingBag className="w-6 h-6 text-[#1A1A1A]" />
              {cart.length > 0 && (
                <span className="absolute -top-1 -right-1 bg-[#FF6321] text-white text-[10px] font-bold w-5 h-5 flex items-center justify-center rounded-full border-2 border-white">
                  {cart.reduce((s, i) => s + i.quantity, 0)}
                </span>
              )}
            </button>
          </div>
        </header>

        <main className="max-w-7xl mx-auto p-4 md:p-8">
          <AnimatePresence mode="wait">
            {!selectedRestaurant ? (
              <motion.div 
                key="home"
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -20 }}
              >
                {/* Hero Section */}
                <section className="mb-12">
                  <div className="bg-[#1A1A1A] rounded-[32px] p-8 md:p-16 text-white relative overflow-hidden">
                    <div className="relative z-10 max-w-2xl">
                      <h2 className="text-4xl md:text-6xl font-bold mb-6 leading-[0.9] tracking-tight">
                        Craving something <span className="text-[#FF6321]">delicious?</span>
                      </h2>
                      <p className="text-gray-400 text-lg mb-8">Discover the best food from top-rated restaurants in your city, delivered fresh to your doorstep.</p>
                      <div className="flex gap-4">
                        <button className="bg-[#FF6321] text-white px-8 py-4 rounded-2xl font-bold hover:scale-105 transition-transform">
                          Order Now
                        </button>
                        <button className="bg-white/10 backdrop-blur-md text-white px-8 py-4 rounded-2xl font-bold hover:bg-white/20 transition-all">
                          View Offers
                        </button>
                      </div>
                    </div>
                    <div className="absolute right-0 top-0 w-1/2 h-full opacity-20 pointer-events-none">
                      <img src="https://picsum.photos/seed/food-hero/800/800" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    </div>
                  </div>
                </section>

                {/* Restaurant Grid */}
                <section>
                  <div className="flex items-center justify-between mb-8">
                    <h3 className="text-2xl font-bold">Top Restaurants</h3>
                    <div className="flex gap-2">
                      {['All', 'Indian', 'Continental', 'Japanese'].map(filter => (
                        <button key={filter} className="px-4 py-2 rounded-full border border-gray-200 text-sm font-medium hover:border-[#FF6321] hover:text-[#FF6321] transition-all">
                          {filter}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                    {filteredRestaurants.map((res) => (
                      <motion.div 
                        key={res.id}
                        whileHover={{ y: -8 }}
                        className="bg-white rounded-3xl overflow-hidden shadow-sm hover:shadow-xl transition-all cursor-pointer group"
                        onClick={() => setSelectedRestaurant(res)}
                      >
                        <div className="relative h-56 overflow-hidden">
                          <img 
                            src={res.image} 
                            alt={res.name} 
                            className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" 
                            referrerPolicy="no-referrer"
                          />
                          {res.isFeatured && (
                            <div className="absolute top-4 left-4 bg-[#FF6321] text-white text-xs font-bold px-3 py-1 rounded-full">
                              FEATURED
                            </div>
                          )}
                          <div className="absolute bottom-4 right-4 bg-white/90 backdrop-blur-sm px-3 py-1 rounded-lg flex items-center gap-1 shadow-sm">
                            <Star className="w-4 h-4 text-yellow-500 fill-yellow-500" />
                            <span className="text-sm font-bold">{res.rating}</span>
                          </div>
                        </div>
                        <div className="p-6">
                          <div className="flex justify-between items-start mb-2">
                            <h4 className="text-xl font-bold group-hover:text-[#FF6321] transition-colors">{res.name}</h4>
                            <span className="text-xs font-medium text-gray-400 uppercase tracking-widest">{res.cuisine}</span>
                          </div>
                          <p className="text-gray-500 text-sm mb-4 line-clamp-2">{res.description}</p>
                          <div className="flex items-center gap-4 text-gray-400 text-sm border-t border-gray-50 pt-4">
                            <div className="flex items-center gap-1">
                              <Clock className="w-4 h-4" />
                              <span>{res.deliveryTime}</span>
                            </div>
                            <div className="flex items-center gap-1">
                              <Utensils className="w-4 h-4" />
                              <span>Min $200</span>
                            </div>
                          </div>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                </section>
              </motion.div>
            ) : (
              <motion.div 
                key="restaurant"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
              >
                {/* Restaurant Detail View */}
                <button 
                  onClick={() => setSelectedRestaurant(null)}
                  className="mb-6 flex items-center gap-2 text-gray-500 hover:text-[#FF6321] transition-colors font-semibold"
                >
                  <ArrowLeft className="w-5 h-5" />
                  Back to Restaurants
                </button>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                  <div className="lg:col-span-2">
                    <div className="bg-white rounded-[32px] overflow-hidden shadow-sm mb-8">
                      <div className="h-64 relative">
                        <img src={selectedRestaurant.image} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
                        <div className="absolute bottom-8 left-8 text-white">
                          <h2 className="text-4xl font-bold mb-2">{selectedRestaurant.name}</h2>
                          <p className="opacity-80">{selectedRestaurant.cuisine} • {selectedRestaurant.deliveryTime}</p>
                        </div>
                      </div>
                      
                      {/* AI Recommendation Banner */}
                      <div className="p-6 bg-[#FFF5F0] border-b border-[#FFE0D0]">
                        <div className="flex items-start gap-4">
                          <div className="bg-[#FF6321] p-2 rounded-xl">
                            <Sparkles className="text-white w-5 h-5" />
                          </div>
                          <div>
                            <h5 className="font-bold text-[#FF6321] mb-1 flex items-center gap-2">
                              AI Recommendation
                              {isAiLoading && <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1 }}><Sparkles className="w-3 h-3" /></motion.div>}
                            </h5>
                            <p className="text-sm text-[#8B4513] italic leading-relaxed">
                              {aiRecommendation || "Analyzing the menu to find your perfect match..."}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="p-8">
                        <h3 className="text-2xl font-bold mb-8">Menu</h3>
                        <div className="space-y-8">
                          {menuItems.map(item => (
                            <div key={item.id} className="flex gap-6 group">
                              <div className="flex-1">
                                <div className="flex items-center gap-2 mb-1">
                                  <div className={`w-3 h-3 rounded-full ${item.isVeg ? 'bg-green-500' : 'bg-red-500'}`} />
                                  <h5 className="text-lg font-bold group-hover:text-[#FF6321] transition-colors">{item.name}</h5>
                                </div>
                                <p className="text-gray-500 text-sm mb-4">{item.description}</p>
                                <div className="flex items-center justify-between">
                                  <span className="text-xl font-bold">${item.price}</span>
                                  <button 
                                    onClick={() => addToCart(item)}
                                    className="bg-white border-2 border-gray-100 text-[#FF6321] px-6 py-2 rounded-xl font-bold hover:bg-[#FF6321] hover:text-white hover:border-[#FF6321] transition-all shadow-sm"
                                  >
                                    ADD
                                  </button>
                                </div>
                              </div>
                              <div className="w-32 h-32 rounded-2xl overflow-hidden shrink-0">
                                <img src={item.image} className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" referrerPolicy="no-referrer" />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Sidebar Info */}
                  <div className="space-y-6">
                    <div className="bg-white rounded-3xl p-6 shadow-sm">
                      <h4 className="font-bold mb-4">Restaurant Info</h4>
                      <div className="space-y-4">
                        <div className="flex justify-between text-sm">
                          <span className="text-gray-400">Rating</span>
                          <span className="font-bold flex items-center gap-1">
                            <Star className="w-4 h-4 text-yellow-500 fill-yellow-500" />
                            {selectedRestaurant.rating}
                          </span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-gray-400">Delivery Time</span>
                          <span className="font-bold">{selectedRestaurant.deliveryTime}</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-gray-400">Average Cost</span>
                          <span className="font-bold">$400 for two</span>
                        </div>
                      </div>
                    </div>

                    <div className="bg-[#1A1A1A] rounded-3xl p-6 text-white">
                      <h4 className="font-bold mb-4 flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-[#FF6321]" />
                        EatNow Prime
                      </h4>
                      <p className="text-sm text-gray-400 mb-6">Get free delivery and exclusive discounts on every order.</p>
                      <button className="w-full bg-[#FF6321] text-white py-3 rounded-xl font-bold hover:scale-105 transition-transform">
                        Join Now
                      </button>
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        {/* Cart Drawer */}
        <AnimatePresence>
          {isCartOpen && (
            <>
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsCartOpen(false)}
                className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50"
              />
              <motion.div 
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                className="fixed right-0 top-0 h-full w-full max-w-md bg-white z-50 shadow-2xl flex flex-col"
              >
                <div className="p-6 border-b border-gray-100 flex items-center justify-between">
                  <h3 className="text-2xl font-bold">Your Cart</h3>
                  <button onClick={() => setIsCartOpen(false)} className="p-2 hover:bg-gray-100 rounded-full">
                    <X className="w-6 h-6" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-6">
                  {cart.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center">
                      <div className="bg-gray-50 p-8 rounded-full mb-6">
                        <ShoppingBag className="w-16 h-16 text-gray-200" />
                      </div>
                      <h4 className="text-xl font-bold mb-2">Your cart is empty</h4>
                      <p className="text-gray-400">Add some delicious items from the menu to get started.</p>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {cart.map(item => (
                        <div key={item.id} className="flex gap-4">
                          <div className="w-20 h-20 rounded-xl overflow-hidden shrink-0">
                            <img src={item.image} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                          </div>
                          <div className="flex-1">
                            <h5 className="font-bold mb-1">{item.name}</h5>
                            <p className="text-sm text-gray-400 mb-2">${item.price}</p>
                            <div className="flex items-center gap-3">
                              <button onClick={() => removeFromCart(item.id)} className="p-1 bg-gray-100 rounded-lg hover:bg-gray-200">
                                <Minus className="w-4 h-4" />
                              </button>
                              <span className="font-bold">{item.quantity}</span>
                              <button onClick={() => addToCart(item)} className="p-1 bg-gray-100 rounded-lg hover:bg-gray-200">
                                <Plus className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="font-bold">${item.price * item.quantity}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {cart.length > 0 && (
                  <div className="p-6 bg-gray-50 border-t border-gray-100">
                    <div className="space-y-2 mb-6">
                      <div className="flex justify-between text-gray-500">
                        <span>Subtotal</span>
                        <span>${cartTotal}</span>
                      </div>
                      <div className="flex justify-between text-gray-500">
                        <span>Delivery Fee</span>
                        <span>$40</span>
                      </div>
                      <div className="flex justify-between text-xl font-bold pt-2 border-t border-gray-200">
                        <span>Total</span>
                        <span>${cartTotal + 40}</span>
                      </div>
                    </div>
                    <button 
                      onClick={placeOrder}
                      className="w-full bg-[#FF6321] text-white py-4 rounded-2xl font-bold text-lg hover:bg-[#E5591D] transition-all shadow-lg shadow-[#FF6321]/20"
                    >
                      Checkout
                    </button>
                  </div>
                )}
              </motion.div>
            </>
          )}
        </AnimatePresence>

        {/* Footer */}
        <footer className="bg-[#1A1A1A] text-white py-16 px-4 md:px-8 mt-20">
          <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-4 gap-12">
            <div className="col-span-1 md:col-span-2">
              <div className="flex items-center gap-2 mb-6">
                <div className="bg-[#FF6321] p-2 rounded-xl">
                  <Utensils className="text-white w-6 h-6" />
                </div>
                <h1 className="text-2xl font-black tracking-tighter">EATNOW</h1>
              </div>
              <p className="text-gray-400 max-w-sm mb-8">
                Your favorite food, delivered fast. We use AI to help you find the perfect meal every time.
              </p>
              <div className="flex gap-4">
                {['App Store', 'Play Store'].map(store => (
                  <button key={store} className="bg-white/10 px-6 py-3 rounded-xl text-sm font-bold hover:bg-white/20 transition-all">
                    {store}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <h5 className="font-bold mb-6">Company</h5>
              <ul className="space-y-4 text-gray-400 text-sm">
                <li>About Us</li>
                <li>Team</li>
                <li>Careers</li>
                <li>Blog</li>
              </ul>
            </div>
            <div>
              <h5 className="font-bold mb-6">Support</h5>
              <ul className="space-y-4 text-gray-400 text-sm">
                <li>Help Center</li>
                <li>Safety Center</li>
                <li>Terms of Service</li>
                <li>Privacy Policy</li>
              </ul>
            </div>
          </div>
          <div className="max-w-7xl mx-auto border-t border-white/10 mt-16 pt-8 text-center text-gray-500 text-sm">
            © 2026 EatNow Food Delivery Platform. All rights reserved.
          </div>
        </footer>
      </div>
    </ErrorBoundary>
  );
}
