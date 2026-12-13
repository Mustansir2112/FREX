

export function App() {


  return (
    <main className="min-h-screen bg-white">
      {/* Hero Section */}
      <section className="bg-white py-20">
        <div className="container mx-auto px-6 text-center">
          <h1 className="text-5xl font-bold text-gray-900 leading-tight">Ship Projects Without the Chaos</h1>
          <p className="mt-4 text-xl text-gray-600 max-w-2xl mx-auto">
            TaskPilot uses AI to prioritize your tasks, ensuring your team focuses on what truly matters.
          </p>
          <button className="mt-8 px-8 py-4 bg-indigo-600 text-white text-lg font-semibold rounded-lg shadow-md hover:bg-indigo-700 transition duration-300">
            Start Free Trial
          </button>
        </div>
      </section>

      {/* Features Grid */}
      <section className="py-20 bg-indigo-300 ring-2 ring-indigo-500">
        <div className="container mx-auto px-6">
          <h2 className="text-4xl font-bold text-center text-gray-900 mb-12">Features Designed for Success</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8">
            <div className="bg-white p-6 rounded-lg shadow-md text-center">
              <h3 className="text-xl font-semibold text-gray-800 mb-3">AI Prioritization</h3>
              <p className="text-gray-600">Let AI intelligently sort your tasks so you always know what's next.</p>
            </div>
            <div className="bg-white p-6 rounded-lg shadow-md text-center">
              <h3 className="text-xl font-semibold text-gray-800 mb-3">Collaborative Workspaces</h3>
              <p className="text-gray-600">Seamlessly work with your team in shared, dynamic environments.</p>
            </div>
            <div className="bg-white p-6 rounded-lg shadow-md text-center">
              <h3 className="text-xl font-semibold text-gray-800 mb-3">Intuitive Dashboards</h3>
              <p className="text-gray-600">Visualize progress and bottlenecks with easy-to-understand dashboards.</p>
            </div>
            <div className="bg-white p-6 rounded-lg shadow-md text-center">
              <h3 className="text-xl font-semibold text-gray-800 mb-3">Customizable Workflows</h3>
              <p className="text-gray-600">Adapt TaskPilot to your team's unique processes and needs.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing Table */}
      <section className="py-20 bg-white">
        <div className="container mx-auto px-6">
          <h2 className="text-4xl font-bold text-center text-gray-900 mb-12">Simple, Transparent Pricing</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 max-w-4xl mx-auto">
            <div className="bg-gray-50 p-8 rounded-lg shadow-md text-center border border-gray-200">
              <h3 className="text-2xl font-semibold text-gray-800 mb-4">Starter</h3>
              <p className="text-5xl font-bold text-indigo-600 mb-4">$19<span className="text-xl text-gray-600">/month</span></p>
              <ul className="text-gray-700 text-left space-y-2 mb-6">
                <li>✓ Up to 5 users</li>
                <li>✓ Basic AI prioritization</li>
                <li>✓ Standard support</li>
              </ul>
              <button className="w-full px-6 py-3 bg-indigo-500 text-white font-semibold rounded-lg hover:bg-indigo-600 transition duration-300">Choose Plan</button>
            </div>
            <div className="bg-indigo-600 p-8 rounded-lg shadow-xl text-center border border-indigo-700 transform scale-105">
              <h3 className="text-2xl font-semibold text-white mb-4">Pro</h3>
              <p className="text-5xl font-bold text-white mb-4">$49<span className="text-xl text-indigo-200">/month</span></p>
              <ul className="text-indigo-100 text-left space-y-2 mb-6">
                <li>✓ Up to 20 users</li>
                <li>✓ Advanced AI prioritization</li>
                <li>✓ Priority support</li>
                <li>✓ Custom workflows</li>
              </ul>
              <button className="w-full px-6 py-3 bg-white text-indigo-600 font-semibold rounded-lg hover:bg-indigo-100 transition duration-300">Choose Plan</button>
            </div>
            <div className="bg-gray-50 p-8 rounded-lg shadow-md text-center border border-gray-200">
              <h3 className="text-2xl font-semibold text-gray-800 mb-4">Enterprise</h3>
              <p className="text-5xl font-bold text-indigo-600 mb-4">$99<span className="text-xl text-gray-600">/month</span></p>
              <ul className="text-gray-700 text-left space-y-2 mb-6">
                <li>✓ Unlimited users</li>
                <li>✓ Dedicated AI engine</li>
                <li>✓ 24/7 Premium support</li>
                <li>✓ Onboarding & training</li>
              </ul>
              <button className="w-full px-6 py-3 bg-indigo-500 text-white font-semibold rounded-lg hover:bg-indigo-600 transition duration-300">Choose Plan</button>
            </div>
          </div>
        </div>
      </section>

      {/* Testimonials */}
      <section className="py-20 bg-gray-50">
        <div className="container mx-auto px-6">
          <h2 className="text-4xl font-bold text-center text-gray-900 mb-12">What Our Customers Say</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="bg-white p-8 rounded-lg shadow-md mx-auto">
              <p className="text-lg text-gray-700 italic mb-4">"TaskPilot has revolutionized how we manage projects. The AI prioritization is a game-changer!"</p>
              <p className="font-semibold text-gray-900">- Jane Doe, CTO at TechCorp</p>
            </div>

          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-indigo-700 py-20">
        <div className="container mx-auto px-6 text-center">
          <h2 className="text-4xl font-bold text-white mb-6">Ready to Ship Projects Without the Chaos?</h2>
          <p className="text-xl text-indigo-100 max-w-2xl mx-auto mb-8">
            Join thousands of teams who are already experiencing the power of AI-driven project management.
          </p>
          <button className="px-10 py-5 bg-white text-indigo-700 text-xl font-semibold rounded-lg shadow-lg hover:bg-indigo-100 transition duration-300">
            Start Your Free Trial Today
          </button>
        </div>
      </section>

      {/* Footer */}
      <footer className="bg-gray-900 text-gray-300 py-12">
        <div className="container mx-auto px-6 grid grid-cols-1 md:grid-cols-3 gap-8">
          <div>
            <h4 className="text-white text-lg font-semibold mb-4">TaskPilot</h4>
            <p className="text-sm leading-relaxed">123 Innovation Drive<br />San Francisco, CA 94107</p>
          </div>
          <div>
            <h4 className="text-white text-lg font-semibold mb-4">Contact</h4>
            <p className="text-sm">Phone: (555) 123-4567</p>
            <p className="text-sm">Email: hello@taskpilot.com</p>
          </div>
          <div>
            <h4 className="text-white text-lg font-semibold mb-4">Company</h4>
            <p className="text-sm">© 2024 TaskPilot Inc.</p>
            <p className="text-sm">All rights reserved.</p>
          </div>
        </div>
      </footer>
    </main>
  );
}