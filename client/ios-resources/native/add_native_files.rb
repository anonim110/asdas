# Adds Murmur's native Swift sources to the generated Capacitor Xcode project
# and makes the storyboard start from MurmurTabBarController.
# Usage (from client/): ruby ios-resources/native/add_native_files.rb
require 'xcodeproj'
require 'fileutils'

src_dir = File.join(__dir__)
app_dir = 'ios/App/App'
files = Dir[File.join(src_dir, '*.swift')]
files.each { |f| FileUtils.cp(f, app_dir) }

project = Xcodeproj::Project.open('ios/App/App.xcodeproj')
target = project.targets.find { |t| t.name == 'App' } or abort('App target not found')
group = project.main_group.children.find { |g| g.display_name == 'App' } or abort('App group not found')
files.each do |f|
  name = File.basename(f)
  ref = group.files.find { |r| r.display_name == name } || group.new_reference(name)
  target.source_build_phase.add_file_reference(ref, true)
  puts "added #{name}"
end
project.save

storyboard = File.join(app_dir, 'Base.lproj', 'Main.storyboard')
xml = File.read(storyboard)
patched = xml.sub(/customClass="CAPBridgeViewController" customModule="Capacitor"/,
                  'customClass="MurmurTabBarController" customModule="App" customModuleProvider="target"')
abort('storyboard root view controller not found') if patched == xml
File.write(storyboard, patched)
puts 'storyboard → MurmurTabBarController'
